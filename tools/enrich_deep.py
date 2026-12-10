"""Deep public data enricher for RelayPrice stations (stdlib only, read-only public GETs).

Enriches active priced & verified gateway stations with rich buyer-grade public telemetry:
  1. Public `/api/notice` & `/api/about` sanitized plain-text excerpts + promo/policy tags
     (refund policy, check-in perks, Claude Code / Codex mentions, contact/group hints).
  2. Sub2API `/api/v1/settings/public` deep metadata (site_name, registration, announcement,
     contact/docs, payment hints) for the 3,000+ Sub2API relays.
  3. Persists cleanly to `data/deep-enrichment.json` (incremental & resumable; merges with
     existing `data/station-contacts.json`, `data/intel.json`, `data/ops/owner-clusters.csv`,
     and `data/raw/*.json.gz` during `tools/ingest_d1.py`).

Usage:
  py -3.12 tools/enrich_deep.py --workers 96 --timeout 4.5 --deadline 240 --max-stations 3500
"""
from __future__ import annotations

import argparse
import gzip
import html
import json
import math
import re
import ssl
import sys
import threading
import time
import urllib.error
import urllib.parse
import urllib.request
from concurrent.futures import ThreadPoolExecutor
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import refresh as R  # noqa: E402

OUT_PATH = DATA / "deep-enrichment.json"

_TAG_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", re.I | re.S)
_HTML_RE = re.compile(r"<[^>]+>")
_WS_RE = re.compile(r"\s+")
_SECRET_RE = re.compile(r"\bsk-[A-Za-z0-9_-]{12,}\b")

STATUS_LINK_RE = re.compile(
    r"https?://(?:(?:status|uptime|monitor|health|check|stats|probe|tz)\.[a-z0-9.-]+|"
    r"[a-z0-9.-]+\.(?:statuspage\.io|betteruptime\.com|betterstack\.com|instatus\.com|uptimerobot\.com|checklyhq\.com|hetrixtools\.com)|"
    r"[a-z0-9.-]+/(?:status|uptime|monitor)(?:/[a-z0-9._-]+)?)",
    re.I,
)
_STATUS_HOST_BLOCKLIST = (
    "github.com",
    "openai.com",
    "anthropic.com",
    "google.com",
    "cloudflare.com",
    "cloudflarestatus.com",
    "status.claude.com",
)
_CARD_SHOP_URL_RE = re.compile(
    r"(?:ldxp\.cn|catfk\.com|dujiaoka|yunmao|wzyp|faka|fk\.|(^|://)shop\.|/shop/|/store\b)",
    re.I,
)
_PAY_IGNORED_KEYS = frozenset({"default_provider", "recommended_provider"})
_OPENERS_LOCK = threading.Lock()
_OPENERS: dict[str, urllib.request.OpenerDirector] = {}

PROMO_PATTERNS: tuple[tuple[str, re.Pattern[str]], ...] = (
    ("支持签到", re.compile(r"签到|check[- ]?in|每日领", re.I)),
    ("送体验金", re.compile(r"注册送|新人送|体验金|免费额度|赠送\s*[\$¥]?\d", re.I)),
    ("支持退款", re.compile(r"支持退款|可退|随时退|无理由退|refund", re.I)),
    ("不退款", re.compile(r"不支持退款|不予退款|售出不退|概不退", re.I)),
    ("邀请返佣", re.compile(r"邀请奖励|邀请返佣|推广返利|aff", re.I)),
    ("支持支付宝", re.compile(r"支付宝|alipay", re.I)),
    ("支持微信", re.compile(r"微信支付|wechat\s*pay|wxpay", re.I)),
    ("支持USDT", re.compile(r"\busdt\b|trc20|erc20|加密货币", re.I)),
    ("支持发卡", re.compile(r"发卡|卡密|兑换码|cdk|闲鱼|淘宝", re.I)),
    ("Claude Code", re.compile(r"claude\s*code|anthropic\s*原生|cc\s*专属", re.I)),
    ("Codex", re.compile(r"\bcodex\b|responses\s*接口", re.I)),
    ("支持发票", re.compile(r"开票|发票|对公|企业签约", re.I)),
)


def _clean_text(raw: Any, limit: int = 280) -> str:
    if not isinstance(raw, str) or not raw.strip():
        return ""
    s = _TAG_RE.sub(" ", raw)
    s = _HTML_RE.sub(" ", s)
    s = html.unescape(s)
    s = _SECRET_RE.sub("[redacted]", s)
    s = _WS_RE.sub(" ", s).strip()
    # Strip markdown image/link noise while keeping readable text
    s = re.sub(r"!\[[^\]]*\]\([^)]+\)", "", s)
    s = re.sub(r"\[([^\]]+)\]\([^)]+\)", r"\1", s)
    s = _WS_RE.sub(" ", s).strip()
    return s[:limit]


def _extract_tags(text: str) -> list[str]:
    if not text:
        return []
    found = [label for label, rx in PROMO_PATTERNS if rx.search(text)]
    if "不退款" in found and "支持退款" in found:
        found.remove("支持退款")
    return found[:8]


def _load_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _get_opener(proxy: str = "") -> urllib.request.OpenerDirector:
    """Return a cached thread-safe OpenerDirector honoring --proxy or env HTTP(S)_PROXY."""
    key = proxy.strip()
    with _OPENERS_LOCK:
        cached = _OPENERS.get(key)
        if cached is not None:
            return cached
        ssl_ctx = R._SSL_CTX or ssl.create_default_context()
        if not key:
            proxy_handler = urllib.request.ProxyHandler()
        elif key.lower() in ("none", "direct"):
            proxy_handler = urllib.request.ProxyHandler({})
        else:
            p_url = key if "://" in key else f"http://{key}"
            proxy_handler = urllib.request.ProxyHandler({"http": p_url, "https": p_url})
        opener = urllib.request.build_opener(proxy_handler, urllib.request.HTTPSHandler(context=ssl_ctx))
        _OPENERS[key] = opener
        return opener


def _fetch_json_body(
    url: str,
    ua: str,
    timeout: float,
    proxy: str = "",
    max_bytes: int = 262_144,
) -> Any:
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": "application/json"})
    opener = _get_opener(proxy)
    try:
        with opener.open(req, timeout=timeout) as r:
            if r.status != 200:
                return None
            raw = r.read(max_bytes).decode("utf-8", "replace")
            return json.loads(raw)
    except Exception:  # noqa: BLE001
        return None


def _opt_bool(d: dict[str, Any], *keys: str) -> bool | None:
    for k in keys:
        if k not in d:
            continue
        v = d[k]
        if isinstance(v, bool):
            return v
        if isinstance(v, int) and v in (0, 1):
            return bool(v)
        if isinstance(v, str) and v.strip().lower() in ("true", "false", "1", "0"):
            return v.strip().lower() in ("true", "1")
    return None


def _finite_float(v: Any, lo: float = 0.0, hi: float = 1e9, ndigits: int = 4) -> float | None:
    if v is None or isinstance(v, bool):
        return None
    try:
        x = float(v)
    except (TypeError, ValueError):
        return None
    if not math.isfinite(x) or not (lo < x <= hi):
        return None
    return round(x, ndigits)


def _safe_public_url(raw: Any, cap: int = 200) -> str | None:
    s = str(raw or "").strip()
    if not s or "{" in s or "}" in s or any(ch.isspace() for ch in s):
        return None
    try:
        sp = urllib.parse.urlsplit(s)
    except ValueError:
        return None
    if sp.scheme.lower() not in ("http", "https") or not sp.hostname or "." not in sp.hostname:
        return None
    h = sp.hostname.lower()
    if h in ("localhost", "0.0.0.0", "127.0.0.1") or h.startswith(("127.", "10.", "192.168.")):
        return None
    if h.startswith("172."):
        parts = h.split(".")
        if len(parts) >= 2 and parts[1].isdigit() and 16 <= int(parts[1]) <= 31:
            return None
    return s[:cap]


def _extract_status_links_from_html(raw_html: str) -> list[str]:
    if not isinstance(raw_html, str) or not raw_html.strip():
        return []
    unescaped = html.unescape(raw_html)
    out: list[str] = []
    for m in STATUS_LINK_RE.findall(unescaped):
        u = m.rstrip(").,;\"'<>] ")
        su = _safe_public_url(u)
        if not su:
            continue
        host = (urllib.parse.urlsplit(su).hostname or "").lower()
        if any(b in host for b in _STATUS_HOST_BLOCKLIST):
            continue
        if su not in out:
            out.append(su)
        if len(out) >= 4:
            break
    return out


def _match_pay_text(text: str, out: list[str], *, allow_generic_wechat: bool = False) -> None:
    low = text.strip().lower()
    if not low or low in _PAY_IGNORED_KEYS or low.endswith("_sort_order"):
        return

    def _add(code: str) -> None:
        if code not in out:
            out.append(code)

    if any(k in low for k in ("alipay", "zfb", "支付宝", "antom")):
        _add("alipay")
    if allow_generic_wechat:
        if any(k in low for k in ("wechat", "wxpay", "weixin", "tenpay", "微信")):
            _add("wechat_pay")
    else:
        if re.search(r"wechat|wxpay|weixin|tenpay|微信支付|微信充值|微信付款|微信收款", low):
            _add("wechat_pay")
    if re.search(r"\bstripe\b", low):
        _add("stripe")
    if re.search(r"\busdt\b|trc20|erc20|crypto|monero|加密货币|数字货币", low):
        _add("usdt")
    if re.search(r"card_shop|exchange_code|\bcdk\b|发卡|卡密|兑换码|独角数卡|云猫|ldxp|catfk|wzyp", low):
        _add("card_shop")
    if re.search(r"\bepay\b|易支付|码支付|suixingpay", low):
        _add("epay")
    if re.search(r"bank_transfer|对公转账|银行转账|对公打款|公户", low):
        _add("bank_transfer")
    if "paypal" in low:
        _add("paypal")
    if re.search(r"\bonline\b|在线支付|在线充值", low):
        _add("online")


def _extract_pay_tokens(raw: Any, out: list[str], depth: int = 0) -> None:
    if raw is None or depth > 3:
        return
    if isinstance(raw, str):
        s = raw.strip()
        if not s:
            return
        if s[0] in ("[", "{"):
            try:
                parsed = json.loads(s)
                _extract_pay_tokens(parsed, out, depth + 1)
                return
            except Exception:  # noqa: BLE001
                pass
        _match_pay_text(s, out, allow_generic_wechat=True)
        return
    if isinstance(raw, list):
        for item in raw[:32]:
            _extract_pay_tokens(item, out, depth + 1)
        return
    if isinstance(raw, dict):
        if raw.get("disabled") is True or raw.get("maintain") is True or raw.get("enabled") is False:
            return
        label_keys = ("type", "id", "key", "name", "label", "title", "channel")
        if any(k in raw for k in label_keys):
            for lk in label_keys:
                val = raw.get(lk)
                if isinstance(val, str) and val.strip():
                    _match_pay_text(val, out, allow_generic_wechat=True)
            return
        for k, v in raw.items():
            kl = str(k or "").strip().lower()
            if not kl or kl in _PAY_IGNORED_KEYS or kl.endswith(("_sort_order", "_fee", "_rate")):
                continue
            if v is False or v == 0 or v is None or v == "":
                continue
            if isinstance(v, dict) and (v.get("disabled") is True or v.get("maintain") is True or v.get("enabled") is False):
                continue
            _match_pay_text(kl, out, allow_generic_wechat=True)
            if isinstance(v, (str, dict)):
                _extract_pay_tokens(v, out, depth + 1)


def _extract_pay_methods(
    src: dict[str, Any],
    *,
    extra_texts: list[str] | None = None,
    chats_raw: Any = None,
) -> list[str]:
    found: list[str] = []

    def _add(code: str) -> None:
        if code not in found:
            found.append(code)

    if _opt_bool(src, "AlipayFaceToFaceEnabled") is True:
        _add("alipay")
    if _opt_bool(src, "enable_stripe_topup", "stripe_enabled") is True:
        _add("stripe")
    if _opt_bool(src, "SuixingpayEnabled") is True:
        _add("epay")
    if _finite_float(src.get("customUsdtRate")) is not None:
        _add("usdt")
    if _finite_float(src.get("customPayPalUsdRate")) is not None or _finite_float(src.get("PayPalMinimumFee")) is not None:
        _add("paypal")
    if _opt_bool(src, "enable_online_topup", "EnableOnlineTopUp", "pay_online") is True:
        _add("online")

    for k in ("payment_methods", "CustomAvailablePayMethods", "pay_methods"):
        if k in src:
            _extract_pay_tokens(src.get(k), found)

    tu_link = _safe_public_url(src.get("top_up_link"))
    if tu_link:
        _add("card_shop" if _CARD_SHOP_URL_RE.search(tu_link) else "online")

    if isinstance(chats_raw, list):
        for ch in chats_raw[:20]:
            if isinstance(ch, dict):
                for ck in ch.keys():
                    _match_pay_text(str(ck), found, allow_generic_wechat=False)
            elif isinstance(ch, str):
                _match_pay_text(ch, found, allow_generic_wechat=False)

    for txt in extra_texts or []:
        if txt:
            _match_pay_text(txt, found, allow_generic_wechat=False)

    ordered = [c for c in found if c != "online"]
    if "online" in found:
        ordered.append("online")
    return ordered[:8]


def _merge_pay_lists(*lists: list[str] | None) -> list[str]:
    merged: list[str] = []
    for lst in lists:
        if not lst:
            continue
        for c in lst:
            if c and c not in merged:
                merged.append(c)
    ordered = [c for c in merged if c != "online"]
    if "online" in merged:
        ordered.append("online")
    return ordered[:8]


def _parse_builtin_uptime(origin: str, u_doc: Any) -> dict[str, Any] | None:
    if not isinstance(u_doc, dict) or u_doc.get("success") is False:
        return None
    cats = u_doc.get("data")
    if not isinstance(cats, list) or not cats:
        return None
    total_count = 0
    up_count = 0
    uptimes: list[float] = []
    for cat in cats:
        if not isinstance(cat, dict):
            continue
        mons = cat.get("monitors")
        if not isinstance(mons, list):
            continue
        for mon in mons:
            if not isinstance(mon, dict):
                continue
            total_count += 1
            st = mon.get("status")
            if st == 1 or st is True or str(st).strip().lower() in ("1", "up", "ok", "operational"):
                up_count += 1
            up_val = mon.get("uptime")
            if isinstance(up_val, (int, float)) and not isinstance(up_val, bool):
                uv = float(up_val)
                if math.isfinite(uv):
                    if 0.0 <= uv <= 1.0:
                        uptimes.append(uv * 100.0)
                    elif 1.0 < uv <= 100.0:
                        uptimes.append(uv)
    if total_count <= 0:
        return None
    avg_uptime = round(sum(uptimes) / len(uptimes), 2) if uptimes else None
    return {
        "url": f"{origin}/uptime",
        "monitors": total_count,
        "upCount": up_count,
        "uptime24h": avg_uptime,
        "checkedAt": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
    }


def enrich_one(dom: str, origin: str, system: str, ua: str, timeout: float, proxy: str = "") -> dict[str, Any] | None:
    origin = origin.rstrip("/")
    out: dict[str, Any] = {"enriched_at": R.now_iso(), "system": system}
    combined_txt = []

    if system == "sub2api":
        doc = _fetch_json_body(f"{origin}/api/v1/settings/public", ua, timeout, proxy=proxy)
        d = (doc.get("data") if isinstance(doc, dict) else None) if doc else None
        if not isinstance(d, dict):
            return None
        for k in ("site_name", "site_subtitle", "contact_info", "doc_url", "registration_enabled", "email_verify_enabled", "linuxdo_oauth_enabled", "turnstile_enabled", "purchase_subscription_enabled"):
            if k in d and d[k] not in (None, ""):
                out[k] = d[k] if not isinstance(d[k], str) else _clean_text(d[k], 160)
        ann = _clean_text(d.get("announcement") or d.get("home_content") or d.get("site_subtitle") or "", 280)
        if ann:
            out["notice_excerpt"] = ann
            combined_txt.append(ann)
        if out.get("contact_info"):
            combined_txt.append(str(out["contact_info"]))
    else:
        n_doc = _fetch_json_body(f"{origin}/api/notice", ua, timeout, proxy=proxy)
        notice_raw = n_doc.get("data") if isinstance(n_doc, dict) else None
        notice_txt = _clean_text(notice_raw, 280)
        if notice_txt:
            out["notice_excerpt"] = notice_txt
            combined_txt.append(notice_txt)

        a_doc = _fetch_json_body(f"{origin}/api/about", ua, timeout, proxy=proxy)
        about_raw = a_doc.get("data") if isinstance(a_doc, dict) else None
        about_txt = _clean_text(about_raw, 240)
        if about_txt and about_txt != notice_txt:
            out["about_excerpt"] = about_txt
            combined_txt.append(about_txt)

        h_doc = _fetch_json_body(f"{origin}/api/home_page_content", ua, timeout, proxy=proxy)
        home_raw = h_doc.get("data") if isinstance(h_doc, dict) else None
        home_txt = _clean_text(home_raw, 720)
        if home_txt and home_txt not in (notice_txt, about_txt):
            out["home_excerpt"] = home_txt
            combined_txt.append(home_txt)

        # Anonymous public /api/status summary
        st_doc = _fetch_json_body(f"{origin}/api/status", ua, timeout, proxy=proxy)
        sd = (
            st_doc.get("data")
            if isinstance(st_doc, dict) and isinstance(st_doc.get("data"), dict) and st_doc.get("success") is not False
            else None
        )
        pay_list: list[str] = []
        if isinstance(sd, dict):
            for out_k, aliases in (
                ("register_enabled", ("register_enabled", "RegisterEnabled", "password_register_enabled", "PasswordRegisterEnabled")),
                ("email_verify_enabled", ("email_verification", "email_verify_enabled", "EmailVerificationEnabled")),
                ("turnstile_enabled", ("turnstile_check", "turnstile_enabled", "TurnstileCheckEnabled")),
                ("checkin_enabled", ("checkin_enabled", "CheckinEnabled", "enable_checkin")),
                ("uptime_kuma_enabled", ("uptime_kuma_enabled", "UptimeKumaEnabled")),
                ("enable_stripe_topup", ("enable_stripe_topup", "stripe_enabled")),
                ("enable_online_topup", ("enable_online_topup", "EnableOnlineTopUp", "pay_online")),
            ):
                bv = _opt_bool(sd, *aliases)
                if bv is not None:
                    out[out_k] = bv

            for k in ("min_topup", "topup_min", "min_recharge", "quota_min_topup"):
                mt = _finite_float(sd.get(k), lo=0.0, hi=10000.0, ndigits=2)
                if mt is not None:
                    out["min_topup"] = mt
                    break

            for out_k, src_k, hi, nd in (
                ("stripe_min_topup", "stripe_min_topup", 10000.0, 2),
                ("stripe_unit_price", "stripe_unit_price", 1000.0, 4),
                ("price", "price", 1000.0, 6),
                ("usd_exchange_rate", "usd_exchange_rate", 1000.0, 6),
            ):
                fv = _finite_float(sd.get(src_k), lo=0.0, hi=hi, ndigits=nd)
                if fv is not None:
                    out[out_k] = fv

            qdt = sd.get("quota_display_type")
            if isinstance(qdt, str) and qdt.strip():
                out["quota_display_type"] = qdt.strip().upper()[:16]

            docs_u = _safe_public_url(sd.get("docs_link"))
            if docs_u:
                out["doc_url"] = docs_u

            tu_u = _safe_public_url(sd.get("top_up_link"))
            if tu_u:
                out["status_topup_link"] = tu_u

            footer_raw = sd.get("footer_html")
            footer_txt = _clean_text(footer_raw, 800) if isinstance(footer_raw, str) else ""
            if footer_txt:
                combined_txt.append(footer_txt)
            footer_links = _extract_status_links_from_html(footer_raw) if isinstance(footer_raw, str) else []
            for sk in ("StatusPageUrl", "status_page_url"):
                spu = _safe_public_url(sd.get(sk))
                if spu and spu not in footer_links:
                    footer_links.append(spu)
            if footer_links:
                out["footer_status_links"] = footer_links[:4]

            pay_list = _extract_pay_methods(
                sd,
                extra_texts=[footer_txt] if footer_txt else None,
                chats_raw=sd.get("chats"),
            )

        # Anonymous public /api/topup/info
        t_doc = _fetch_json_body(f"{origin}/api/topup/info", ua, timeout, proxy=proxy)
        td: dict[str, Any] | None = None
        if isinstance(t_doc, dict) and t_doc.get("success") is not False:
            if isinstance(t_doc.get("data"), dict):
                td = t_doc["data"]
            elif any(k in t_doc for k in ("min_topup", "pay_methods", "stripe_min_topup", "enable_stripe_topup", "enable_online_topup")):
                td = t_doc
        if isinstance(td, dict):
            if "min_topup" not in out:
                for k in ("min_topup", "topup_min", "min_recharge", "quota_min_topup"):
                    mt = _finite_float(td.get(k), lo=0.0, hi=10000.0, ndigits=2)
                    if mt is not None:
                        out["min_topup"] = mt
                        break
            if "stripe_min_topup" not in out:
                smt = _finite_float(td.get("stripe_min_topup"), lo=0.0, hi=10000.0, ndigits=2)
                if smt is not None:
                    out["stripe_min_topup"] = smt
            if "enable_stripe_topup" not in out:
                es = _opt_bool(td, "enable_stripe_topup", "stripe_enabled")
                if es is not None:
                    out["enable_stripe_topup"] = es
            if "enable_online_topup" not in out:
                eo = _opt_bool(td, "enable_online_topup", "EnableOnlineTopUp", "pay_online")
                if eo is not None:
                    out["enable_online_topup"] = eo
            if "price" not in out:
                pv = _finite_float(td.get("price"), lo=0.0, hi=1000.0, ndigits=6)
                if pv is not None:
                    out["price"] = pv
            if "usd_exchange_rate" not in out:
                fxv = _finite_float(td.get("usd_exchange_rate"), lo=0.0, hi=1000.0, ndigits=6)
                if fxv is not None:
                    out["usd_exchange_rate"] = fxv
            topup_pay = _extract_pay_methods(td)
            pay_list = _merge_pay_lists(pay_list, topup_pay)

        if pay_list:
            out["pay_methods_raw"] = pay_list

        # Probe /api/uptime/status ONLY when uptime_kuma_enabled is True (or fast check when status omitted it)
        if out.get("uptime_kuma_enabled") is True or (sd is None and out.get("uptime_kuma_enabled") is None):
            u_doc = _fetch_json_body(f"{origin}/api/uptime/status", ua, timeout, proxy=proxy, max_bytes=524_288)
            bu = _parse_builtin_uptime(origin, u_doc)
            if bu is not None:
                out["built_in_uptime"] = bu

    tags = _extract_tags(" ".join(combined_txt))
    if tags:
        out["policy_tags"] = tags
    if len(out) <= 2:
        return None
    return out


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--workers", type=int, default=96)
    ap.add_argument("--timeout", type=float, default=4.5)
    ap.add_argument("--deadline", type=float, default=240.0)
    ap.add_argument("--max-stations", type=int, default=3500)
    ap.add_argument("--refresh-days", type=float, default=5.0)
    ap.add_argument("--domains-file", type=str, default="", help="Optional newline-separated target domains file (bypasses refresh-days cooldown)")
    ap.add_argument("--proxy", type=str, default="", help="Optional HTTP proxy URL (defaults to HTTP(S)_PROXY env vars if empty)")
    args = ap.parse_args()

    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/2.0)"

    existing: dict[str, dict[str, Any]] = {}
    if OUT_PATH.exists():
        try:
            doc = json.loads(OUT_PATH.read_text(encoding="utf-8"))
            existing = doc.get("stations") if isinstance(doc, dict) and isinstance(doc.get("stations"), dict) else {}
        except Exception:  # noqa: BLE001
            existing = {}

    now_ts = time.time()
    cutoff_s = args.refresh_days * 86400.0
    jobs: list[tuple[str, str, str]] = []

    # 1. Prioritize active priced stations in data/raw/*.json.gz (use endpoints.json to avoid slow gzip reads!)
    endpoints = _load_json(R.ENDPOINTS, {})
    st_doc = _load_json(R.STATE, {})
    if args.domains_file:
        df_path = Path(args.domains_file)
        if df_path.is_file():
            seen_df: set[str] = set()
            for raw_line in df_path.read_text(encoding="utf-8").splitlines():
                dom = raw_line.strip().lower()
                if not dom or dom.startswith("#") or dom in seen_df:
                    continue
                seen_df.add(dom)
                sv = st_doc.get(dom) if isinstance(st_doc, dict) and isinstance(st_doc.get(dom), dict) else {}
                sys_name = str(sv.get("last_system") or "new-api")
                pu = str(endpoints.get(dom) or f"https://{dom}/api/pricing")
                sp = urllib.parse.urlsplit(pu)
                origin = f"{sp.scheme}://{sp.netloc}" if sp.netloc else f"https://{dom}"
                jobs.append((dom, origin, sys_name))
    else:
        for f in sorted(R.RAW.glob("*.json.gz")):
            dom = f.name[:-8]
            prev = existing.get(dom)
            if prev and prev.get("enriched_at"):
                try:
                    dt = R.parse_dt(prev["enriched_at"])
                    if dt and (now_ts - dt.timestamp()) < cutoff_s:
                        continue
                except Exception:  # noqa: BLE001
                    pass
            sv = st_doc.get(dom) if isinstance(st_doc, dict) and isinstance(st_doc.get(dom), dict) else {}
            sys_name = str(sv.get("last_system") or "new-api")
            pu = str(endpoints.get(dom) or f"https://{dom}/api/pricing")
            sp = urllib.parse.urlsplit(pu)
            origin = f"{sp.scheme}://{sp.netloc}" if sp.netloc else f"https://{dom}"
            jobs.append((dom, origin, sys_name))

        # 2. Also enrich Sub2API & New-API verified gateways in stations-state.json
        seen_j = {j[0] for j in jobs}
        if isinstance(st_doc, dict):
            for dom, sv in st_doc.items():
                if dom in seen_j or not isinstance(sv, dict) or not sv.get("last_gateway_ok"):
                    continue
                sys_name = str(sv.get("last_system") or "")
                if sys_name not in ("sub2api", "new-api", "one-api", "done-hub", "rix-api"):
                    continue
                prev = existing.get(dom)
                if prev and prev.get("enriched_at"):
                    continue
                origin = str(sv.get("last_gateway_url") or f"https://{dom}").rstrip("/")
                jobs.append((dom, origin, sys_name))

    if args.max_stations > 0:
        jobs = jobs[: args.max_stations]
    print(f"[enrich_deep] existing={len(existing)} todo={len(jobs)} workers={args.workers}", flush=True)

    t0 = time.time()
    ok_cnt = 0
    done_cnt = 0
    batch_size = max(args.workers * 4, 300)
    for off in range(0, len(jobs), batch_size):
        rem = args.deadline - (time.time() - t0)
        if rem <= 5:
            print(f"[enrich_deep] hit deadline ({args.deadline}s), stopping cleanly.", flush=True)
            break
        batch = jobs[off : off + batch_size]
        with R.nowait_pool(args.workers) as pool:
            futs = {pool.submit(enrich_one, d, orig, sysn, ua, args.timeout, args.proxy): d for d, orig, sysn in batch}
            for fut in R.safe_completed(futs, min(rem, 90.0)):
                d = futs[fut]
                done_cnt += 1
                try:
                    res = fut.result()
                except Exception:  # noqa: BLE001
                    res = None
                if res:
                    existing[d] = res
                    ok_cnt += 1
        OUT_PATH.write_text(
            json.dumps({"updated_at": R.now_iso(), "count": len(existing), "stations": existing}, ensure_ascii=False, allow_nan=False),
            encoding="utf-8",
        )
        print(f"  [enrich_deep +{time.time()-t0:.0f}s] {done_cnt}/{len(jobs)} enriched={ok_cnt} total={len(existing)}", flush=True)

    OUT_PATH.write_text(
        json.dumps({"updated_at": R.now_iso(), "count": len(existing), "stations": existing}, ensure_ascii=False, allow_nan=False),
        encoding="utf-8",
    )
    print(json.dumps({"updated_at": R.now_iso(), "elapsed_s": round(time.time() - t0, 1), "processed": done_cnt, "newly_enriched": ok_cnt, "total_enriched": len(existing)}, ensure_ascii=False, indent=2), flush=True)


if __name__ == "__main__":
    main()
