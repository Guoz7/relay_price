"""Read-only harvester & historical preserver for public relay station contact channels.

Extracts contact clues strictly from public endpoints (`/api/status`, `/api/notice`,
`/api/about`, `/api/home_page_content`, Sub2API `/api/v1/settings/public`, and cached
`data/raw/*.json.gz` snapshots) with ZERO authentication or CAPTCHA/WAF bypass, and
merges incrementally into `data/station-contacts.json` so historical contacts survive
future announcement clears or temporary downtime.

Usage:
  py -3.12 tools/contacts.py harvest --workers 96 --timeout 5 --deadline 240 --include-stage0
  py -3.12 tools/contacts.py export-csv
"""
from __future__ import annotations

import argparse
import csv
import gzip
import html as _html_mod
import json
import os
import re
import sys
import time
import urllib.parse
from concurrent.futures import as_completed
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import refresh as R  # noqa: E402

DATA = R.DATA
OPS_DIR = DATA / "ops"
CONTACTS_FILE = DATA / "station-contacts.json"
CONTACTS_CSV = OPS_DIR / "station-contacts.csv"

CONTACT_FIELDS: tuple[str, ...] = (
    "qq_groups",
    "qq_accounts",
    "telegram",
    "wechat",
    "discord",
    "emails",
    "docs_urls",
    "support_urls",
    "shop_urls",
)

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", re.I | re.S)
_HREF_URL_RE = re.compile(r"""(?:href|src)\s*=\s*["'](https?://[^"'\s<>]+|mailto:[^"'\s<>]+)["']""", re.I)
_HTTP_URL_RE = re.compile(r"https?://[^\s<>\"'\]\)`]+", re.I)
_EMAIL_RE = re.compile(r"(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{2,64}@[A-Za-z0-9.-]{2,64}\.[A-Za-z]{2,12})(?![A-Za-z0-9._%+-])")

_QQ_GROUP_RE = re.compile(
    r"(?:QQ\s*群|Q\s*群|交流群|售后群|通知群|客服群|官方群|用户群|粉丝群|反馈群|加群|进群|一群|二群|三群|群号)"
    r"[^\dA-Za-z\n]{0,14}(?:号|为|是)?[:：\s#\-]*([1-9][0-9]{5,10})(?!\d)",
    re.I,
)
_QQ_GROUP_URL_RE = re.compile(r"https?://(?:qm|qun|jq)\.qq\.com/[^\s<>\"'\]\)]+", re.I)
_QQ_ACCT_RE = re.compile(
    r"(?:客服\s*QQ|联系\s*QQ|站长\s*QQ|商务\s*QQ|售后\s*QQ|微信\s*/\s*QQ|QQ\s*/\s*微信|(?<![A-Za-z])QQ(?!\s*群))"
    r"[^\dA-Za-z\n]{0,12}(?:号|为|是)?[:：\s#\-]*([1-9][0-9]{4,10})(?!\d)",
    re.I,
)
_QQ_WPA_URL_RE = re.compile(r"https?://wpa\.qq\.com/[^\s<>\"'\]\)]+", re.I)

_TG_URL_RE = re.compile(r"https?://(?:t\.me|telegram\.me|telegram\.dog)/([A-Za-z0-9_+/\-]{3,64})", re.I)
_TG_SKIP_PATHS = frozenset({"share", "share/url", "proxy", "socks", "iv", "addstickers", "setlanguage", "joinchat"})
_TG_HANDLE_CTX_RE = re.compile(
    r"(?:TG|Telegram|电报|纸飞机|官方频道|客服|群组)[^\n@]{0,24}@([A-Za-z][A-Za-z0-9_]{3,31})\b",
    re.I,
)

_WECHAT_KF_RE = re.compile(r"https?://work\.weixin\.qq\.com/kfid/[A-Za-z0-9_-]+", re.I)
_WECHAT_ID_RE = re.compile(
    r"(?:微信(?:客服|号)?|WeChat|VX|vx|V信|公众号)[^A-Za-z0-9\n]{0,10}[:：\s]*([A-Za-z][A-Za-z0-9_-]{4,29})\b",
    re.I,
)
_WECHAT_STOP = frozenset({
    "http", "https", "work", "weixin", "wechat", "image", "qrcode", "admin",
    "false", "true", "null", "none", "undefined", "support", "contact", "group",
})

_DISCORD_URL_RE = re.compile(r"https?://(?:discord\.gg|discord\.com/invite)/[A-Za-z0-9-]+", re.I)

_DOCS_HOST_RE = re.compile(r"(?:feishu\.cn|larksuite\.com|yuque\.com|notion\.so|notion\.site|gitbook\.io|docs\.|doc\.|wiki\.)", re.I)
_SUPPORT_URL_RE = re.compile(
    r"(?:work\.weixin\.qq\.com/kfid/|linux\.do/|github\.com/|tawk\.to|crisp\.chat|meiqia\.|chatwoot|intercom\.|zendesk\.|jinshuju\.|wjx\.cn|qm\.qq\.com|qun\.qq\.com|wpa\.qq\.com)",
    re.I,
)
_SHOP_ANCHOR_RE = re.compile(r"(?:发卡|购买|购卡|买卡|小店|店铺|商城|充值|兑换码购买|自助下单|购买地址|购买链接)[^\n]{0,40}(https?://[^\s<>\"'\]\)]+)", re.I)

_DATE_NUM_RE = re.compile(r"^(?:19|20)\d{6}$")
_EMAIL_BAD_HOSTS = frozenset({
    "example.com", "example.org", "example.net", "test.com", "domain.com",
    "yourdomain.com", "email.com", "sentry.io", "w3.org", "localhost",
})
_EMAIL_BAD_LOCALS = frozenset({"noreply", "no-reply", "donotreply", "example", "test", "yourname", "username"})
_EMAIL_BAD_SUFFIX = re.compile(r"\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js)$", re.I)
_CONTACT_LINE_RE = re.compile(
    r"(?:QQ|Q群|加群|进群|群号|微信|VX|WeChat|Telegram|TG|电报|Discord|工单|客服|售后|联系|发卡|邮箱|@qq\.com|@gmail\.com|t\.me/)",
    re.I,
)
_NON_HTTP_LINK_RE = re.compile(r"^(?:javascript:|data:|mailto:|cherrystudio://|aionui://)", re.I)
_QQ_EMAIL_NUM_RE = re.compile(r"^([1-9][0-9]{4,10})@qq\.com$", re.I)
_TIER_SORT_ORDER = {
    "stage1_public": 0,
    "stage0_401_login": 1,
    "stage0_sub2api": 2,
    "stage0_api_gateway": 3,
    "stage0_waf_403": 4,
}


def load_contacts(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    """Safely load preserved station contacts keyed by normalized domain."""
    p = (data_dir or DATA) / "station-contacts.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        sts = doc.get("stations") if isinstance(doc, dict) else None
        return sts if isinstance(sts, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _clean_url(raw: Any) -> str | None:
    s = str(raw or "").strip()
    if not s or _NON_HTTP_LINK_RE.match(s):
        return None
    s = s.rstrip(".,;:!?\"'）】》>")
    if not re.match(r"^https?://", s, re.I):
        return None
    try:
        parts = urllib.parse.urlsplit(s)
    except ValueError:
        return None
    if not parts.netloc or "." not in parts.netloc:
        return None
    return urllib.parse.urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path, parts.query, ""))


def _html_to_text_with_links(raw: str) -> tuple[str, list[str]]:
    urls = [u for u in _HREF_URL_RE.findall(raw or "")]
    cleaned = _SCRIPT_STYLE_RE.sub(" ", raw or "")
    cleaned = re.sub(r"<(?:br|p|div|li|tr|h[1-6])\b[^>]*>", "\n", cleaned, flags=re.I)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    plain = _html_mod.unescape(cleaned)
    urls.extend(_HTTP_URL_RE.findall(plain))
    return plain, urls


def _collect_text_fragments(val: Any, out: list[str], depth: int = 0) -> None:
    if depth > 4 or val is None:
        return
    if isinstance(val, str):
        s = val.strip()
        if s and not s.lstrip().lower().startswith("<svg"):
            out.append(s)
        return
    if isinstance(val, dict):
        for k, v in val.items():
            # Skip auth/oauth/config noise keys that never hold public contact clues
            if str(k) in ("chats", "client_id", "turnstile_site_key", "aliyun_captcha_prefix"):
                continue
            _collect_text_fragments(v, out, depth + 1)
        return
    if isinstance(val, list):
        for it in val[:40]:
            _collect_text_fragments(it, out, depth + 1)


def _norm_tg_url(handle_or_path: str) -> str | None:
    p = handle_or_path.strip().strip("/").rstrip(".,;:!?\"'）】》>")
    if not p or p.lower() in _TG_SKIP_PATHS or p.startswith("+") and len(p) < 6:
        if not p.startswith("+"):
            return None
    if len(p) < 3:
        return None
    return f"https://t.me/{p}"


def _valid_email(addr: str) -> bool:
    low = addr.strip().lower()
    if "@" not in low or _EMAIL_BAD_SUFFIX.search(low):
        return False
    local, host = low.split("@", 1)
    if local in _EMAIL_BAD_LOCALS or host in _EMAIL_BAD_HOSTS:
        return False
    if local.startswith(("noreply", "no-reply")):
        return False
    if host == "qq.com" and local in ("12345", "123456", "1234567", "000000"):
        return False
    return True


def _valid_qq_num(num: str) -> bool:
    if _DATE_NUM_RE.match(num):
        return False
    if len(num) >= 8 and len(set(num)) <= 1:
        return False
    return True


def _uniq(seq: list[str], cap: int = 12) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in seq:
        s = str(item or "").strip()
        k = s.lower()
        if s and k not in seen:
            seen.add(k)
            out.append(s)
            if len(out) >= cap:
                break
    return out


def extract_contacts(
    texts_by_source: dict[str, str],
    status_obj: dict[str, Any] | None = None,
    domain: str = "",
) -> dict[str, Any]:
    """Extract normalized multi-channel contacts from raw public station texts & status objects."""
    qq_groups: list[str] = []
    qq_accounts: list[str] = []
    telegram: list[str] = []
    wechat: list[str] = []
    discord: list[str] = []
    emails: list[str] = []
    docs_urls: list[str] = []
    support_urls: list[str] = []
    shop_urls: list[str] = []
    sources_used: list[str] = []
    contact_lines: list[str] = []

    st = status_obj if isinstance(status_obj, dict) else {}

    # 1. Explicit structured status/settings fields (New API & Sub2API)
    for k in ("docs_link", "DocumentInfo", "doc_url"):
        u = _clean_url(st.get(k))
        if u:
            docs_urls.append(u)
            sources_used.append(f"status.{k}")

    for k in ("top_up_link", "purchase_subscription_url", "balance_low_notify_recharge_url"):
        u = _clean_url(st.get(k))
        if u:
            shop_urls.append(u)
            sources_used.append(f"status.{k}")

    for k in ("WechatInfo", "wechat_info"):
        val = str(st.get(k) or "").strip()
        if val:
            u = _clean_url(val)
            if u:
                wechat.append(u)
            sources_used.append(f"status.{k}")

    # Sub2API custom_menu_items & contact_info
    cmi = st.get("custom_menu_items")
    if isinstance(cmi, list):
        for item in cmi[:20]:
            if not isinstance(item, dict):
                continue
            lbl = str(item.get("label") or "").strip()
            url = _clean_url(item.get("url"))
            if not url:
                continue
            if re.search(r"发卡|购买|购卡|充值|订阅|买卡|商城|store|shop|topup", lbl, re.I):
                shop_urls.append(url)
                sources_used.append("menu")
            elif re.search(r"文档|教程|指南|使用|doc|wiki|guide|help", lbl, re.I):
                docs_urls.append(url)
                sources_used.append("menu")
            elif re.search(r"客服|工单|售后|联系|群|社区|论坛|support|tg|qq|discord", lbl, re.I):
                support_urls.append(url)
                sources_used.append("menu")

    frags: list[tuple[str, str]] = []
    for k in ("contact_info", "footer_html", "announcement", "announcements", "home_content", "site_subtitle"):
        if st.get(k):
            tmp: list[str] = []
            _collect_text_fragments(st.get(k), tmp)
            if tmp:
                frags.append((f"status.{k}", "\n".join(tmp)))

    for src_name, raw_txt in sorted(texts_by_source.items()):
        if raw_txt:
            frags.append((src_name, raw_txt))

    for src_name, raw_txt in frags:
        plain, raw_urls = _html_to_text_with_links(raw_txt)
        hit_any = False

        for u_raw in raw_urls:
            u = _clean_url(u_raw)
            if not u:
                continue
            if _QQ_GROUP_URL_RE.match(u):
                qq_groups.append(u)
                hit_any = True
            elif _QQ_WPA_URL_RE.match(u):
                qq_accounts.append(u)
                hit_any = True
            elif _WECHAT_KF_RE.match(u):
                wechat.append(u)
                hit_any = True
            elif _DISCORD_URL_RE.match(u):
                discord.append(u)
                hit_any = True
            elif m_tg := _TG_URL_RE.match(u):
                tgu = _norm_tg_url(m_tg.group(1))
                if tgu:
                    telegram.append(tgu)
                    hit_any = True
            elif _DOCS_HOST_RE.search(u):
                docs_urls.append(u)
                hit_any = True
            elif _SUPPORT_URL_RE.search(u):
                support_urls.append(u)
                hit_any = True

        for u_raw in raw_urls:
            if str(u_raw).lower().startswith("mailto:"):
                em = str(u_raw)[7:].split("?", 1)[0].strip()
                if _valid_email(em):
                    emails.append(em.lower())
                    hit_any = True

        for m in _QQ_GROUP_RE.finditer(plain):
            if _valid_qq_num(m.group(1)):
                qq_groups.append(m.group(1))
                hit_any = True

        grp_set = set(qq_groups)
        for m in _QQ_ACCT_RE.finditer(plain):
            num = m.group(1)
            if num not in grp_set and _valid_qq_num(num):
                qq_accounts.append(num)
                hit_any = True

        for m in _TG_HANDLE_CTX_RE.finditer(plain):
            tgu = _norm_tg_url(m.group(1))
            if tgu:
                telegram.append(tgu)
                hit_any = True

        for m in _WECHAT_ID_RE.finditer(plain):
            wid = m.group(1).strip()
            if wid.lower() not in _WECHAT_STOP:
                wechat.append(wid)
                hit_any = True

        for m in _EMAIL_RE.finditer(plain):
            em = m.group(1).lower()
            if _valid_email(em):
                emails.append(em)
                hit_any = True

        for m in _SHOP_ANCHOR_RE.finditer(plain):
            u = _clean_url(m.group(1))
            if u:
                shop_urls.append(u)
                hit_any = True

        for ln in plain.splitlines():
            clean_ln = re.sub(r"[#*`]+", "", ln).strip()
            clean_ln = re.sub(r"\s+", " ", clean_ln)
            if 6 <= len(clean_ln) <= 220 and _CONTACT_LINE_RE.search(clean_ln):
                contact_lines.append(clean_ln)

        if hit_any or src_name.startswith("status.") and "contact_info" in src_name:
            sources_used.append(src_name)

    # Deduplicate qq_accounts against qq_groups
    gset_lower = {x.lower() for x in qq_groups}
    qq_accounts = [q for q in qq_accounts if q.lower() not in gset_lower]

    rec: dict[str, Any] = {}
    mapped = (
        ("qq_groups", qq_groups),
        ("qq_accounts", qq_accounts),
        ("telegram", telegram),
        ("wechat", wechat),
        ("discord", discord),
        ("emails", emails),
        ("docs_urls", docs_urls),
        ("support_urls", support_urls),
        ("shop_urls", shop_urls),
    )
    for k, vals in mapped:
        u_vals = _uniq(vals)
        if u_vals:
            rec[k] = u_vals

    excerpt = " | ".join(_uniq(contact_lines, cap=4))[:240]
    if excerpt:
        rec["notice_excerpt"] = excerpt
    if rec:
        rec["sources"] = _uniq(sources_used, cap=10)
    return rec


def merge_station_contact(
    old_rec: dict[str, Any] | None,
    new_rec: dict[str, Any],
    now_iso: str,
) -> dict[str, Any] | None:
    """Merge newly harvested contacts with historical record without losing older entries."""
    old = old_rec if isinstance(old_rec, dict) else {}
    merged: dict[str, Any] = {}
    has_data = False
    for f in CONTACT_FIELDS:
        combined = _uniq(list(old.get(f) or []) + list(new_rec.get(f) or []), cap=16)
        if combined:
            merged[f] = combined
            has_data = True
    excerpt = str(new_rec.get("notice_excerpt") or old.get("notice_excerpt") or "").strip()[:240]
    if excerpt:
        merged["notice_excerpt"] = excerpt
        has_data = True
    if not has_data:
        return None
    merged["first_seen"] = str(old.get("first_seen") or now_iso)
    merged["last_seen"] = now_iso if new_rec else str(old.get("last_seen") or now_iso)
    srcs = _uniq(list(old.get("sources") or []) + list(new_rec.get("sources") or []), cap=12)
    if srcs:
        merged["sources"] = srcs
    return merged


def _fetch_text_json(url: str, ua: str, timeout: float) -> tuple[int, Any]:
    code, body, _ = R._get(url, ua, timeout)
    if code != 200 or not body:
        return code or 0, None
    if len(body) > 128_000:
        body = body[:128_000]
    try:
        return 200, json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return 200, None


def _harvest_one(domain: str, ua: str, timeout: float, is_sub2api: bool = False) -> tuple[str, dict[str, Any]]:
    """Read-only public contact fetch for one relay domain."""
    texts: dict[str, str] = {}
    status_obj: dict[str, Any] = {}

    # Seed from existing cached raw snapshot first (zero network)
    raw_p = R.RAW / f"{domain}.json.gz"
    if raw_p.exists():
        try:
            with gzip.open(raw_p, "rt", encoding="utf-8") as fh:
                snap = json.load(fh)
            if isinstance(snap, dict) and isinstance(snap.get("status"), dict):
                status_obj.update(snap["status"])
        except Exception:  # noqa: BLE001
            pass

    origin = f"https://{domain}"
    if is_sub2api:
        code, j = _fetch_text_json(f"{origin}/api/v1/settings/public", ua, timeout)
        if code == 200 and isinstance(j, dict) and isinstance(j.get("data"), dict):
            status_obj.update(j["data"])
        return domain, extract_contacts(texts, status_obj=status_obj, domain=domain)

    # New API / One API / Veloera / Rix public status + announcements
    code_s, js = _fetch_text_json(f"{origin}/api/status", ua, timeout)
    if code_s == 200 and isinstance(js, dict) and isinstance(js.get("data"), dict):
        status_obj.update(js["data"])

    if code_s == 200 or raw_p.exists():
        for ep_key, ep in (("notice", "/api/notice"), ("about", "/api/about")):
            code_e, je = _fetch_text_json(f"{origin}{ep}", ua, min(timeout, 4.5))
            if code_e == 200 and isinstance(je, dict) and je.get("success") is not False:
                d = je.get("data")
                frags: list[str] = []
                _collect_text_fragments(d, frags)
                if frags:
                    texts[ep_key] = "\n".join(frags)

    return domain, extract_contacts(texts, status_obj=status_obj, domain=domain)


def cmd_harvest(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = json.loads((DATA / "stations-state.json").read_text(encoding="utf-8")) if (DATA / "stations-state.json").exists() else {}

    target_set: set[str] = {p.name[:-8] for p in R.RAW.glob("*.json.gz")}
    sub2api_set: set[str] = set()
    if isinstance(state, dict):
        for d, st in state.items():
            if not isinstance(st, dict):
                continue
            sysn = str(st.get("last_system") or "").lower()
            if sysn == "sub2api":
                sub2api_set.add(d)
                if args.include_stage0:
                    target_set.add(d)
            elif args.include_stage0 and (st.get("last_status_http") == 200 or st.get("last_pricing_http") == 401):
                target_set.add(d)

    targets = sorted(target_set)
    if args.only:
        want = {R.norm_domain(x) for x in args.only if R.norm_domain(x)}
        targets = [d for d in targets if d in want] or sorted(want)
    if args.limit > 0:
        targets = targets[: args.limit]

    existing_doc: dict[str, Any] = {}
    if CONTACTS_FILE.exists():
        try:
            existing_doc = json.loads(CONTACTS_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            existing_doc = {}
    prev_stations = existing_doc.get("stations") if isinstance(existing_doc.get("stations"), dict) else {}

    now_iso = R.now_iso()
    t0 = time.time()
    print(f"contacts harvest: probing {len(targets)} stations (workers={args.workers}, timeout={args.timeout}s, deadline={args.deadline}s)", flush=True)

    harvested: dict[str, dict[str, Any]] = {}
    with R.nowait_pool(max(1, args.workers)) as ex:
        futs = {ex.submit(_harvest_one, d, ua, args.timeout, d in sub2api_set): d for d in targets}
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            d = futs[fut]
            try:
                _, rec = fut.result()
                if rec:
                    harvested[d] = rec
            except Exception:  # noqa: BLE001
                pass
            if i % 1000 == 0 or i == len(targets):
                print(f"  [{i}/{len(targets)}] {time.time() - t0:.1f}s with_contacts={len(harvested)}", flush=True)

    merged_stations: dict[str, dict[str, Any]] = {}
    all_domains = sorted(set(prev_stations) | set(harvested))
    for d in all_domains:
        m = merge_station_contact(prev_stations.get(d), harvested.get(d) or {}, now_iso)
        if m:
            merged_stations[d] = m

    out_doc = {
        "updated_at": now_iso,
        "stations_scanned": len(targets),
        "stations_with_contacts": len(merged_stations),
        "stations": merged_stations,
    }
    CONTACTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONTACTS_FILE.write_text(json.dumps(out_doc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    channel_counts = {f: sum(1 for r in merged_stations.values() if r.get(f)) for f in CONTACT_FIELDS}
    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "stations_scanned": len(targets),
        "stations_with_contacts": len(merged_stations),
        "newly_found_or_updated": len(harvested),
        "channel_counts": channel_counts,
    }, ensure_ascii=False, indent=2))


def _load_ledger_meta(ops_dir: Path) -> dict[str, dict[str, str]]:
    p = ops_dir / "station-ledger.csv"
    if not p.exists():
        return {}
    out: dict[str, dict[str, str]] = {}
    try:
        with p.open("r", encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                dom = str(row.get("domain") or "").strip().lower()
                if dom:
                    out[dom] = row
    except Exception:  # noqa: BLE001
        return {}
    return out


def _load_raw_meta(data_dir: Path, dom: str) -> tuple[str, int]:
    p = data_dir / "raw" / f"{dom}.json.gz"
    if not p.exists():
        return "", 0
    try:
        snap = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
        st = snap.get("status") if isinstance(snap.get("status"), dict) else {}
        px = snap.get("pricing") if isinstance(snap.get("pricing"), dict) else {}
        models = px.get("data") if isinstance(px.get("data"), list) else []
        return str(st.get("system_name") or "").strip(), len(models)
    except Exception:  # noqa: BLE001
        return "", 0


def _split_num_links(vals: list[Any]) -> tuple[list[str], list[str]]:
    nums: list[str] = []
    links: list[str] = []
    for v in vals or []:
        s = str(v or "").strip()
        if not s:
            continue
        if s.lower().startswith("http"):
            links.append(s)
        else:
            nums.append(s)
    return _uniq(nums, cap=64), _uniq(links, cap=64)


def export_qq_datasets(data_dir: Path | None = None, ops_dir: Path | None = None) -> dict[str, Any]:
    """Export station owner QQ & service QQ group datasets under data/ops/ (gitignored)."""
    d_dir = data_dir or DATA
    o_dir = ops_dir or OPS_DIR
    sts = load_contacts(d_dir)
    ledger = _load_ledger_meta(o_dir)

    station_rows: list[dict[str, Any]] = []
    for dom, rec in sts.items():
        if not isinstance(rec, dict):
            continue
        grp_nums, grp_links = _split_num_links(rec.get("qq_groups") or [])
        acct_field_nums, acct_links = _split_num_links(rec.get("qq_accounts") or [])
        email_qqs: list[str] = []
        for em in (rec.get("emails") or []):
            m = _QQ_EMAIL_NUM_RE.match(str(em or "").strip())
            if m and _valid_qq_num(m.group(1)):
                email_qqs.append(m.group(1))
        email_qqs = _uniq(email_qqs, cap=32)
        acct_nums = _uniq([*acct_field_nums, *email_qqs], cap=64)
        if not (grp_nums or grp_links or acct_nums or acct_links):
            continue

        meta = ledger.get(dom, {})
        raw_name, models_count = _load_raw_meta(d_dir, dom)
        station_name = str(meta.get("site_name") or "").strip() or raw_name or dom
        tier = str(meta.get("tier") or "").strip() or "unknown"
        acct_sources: dict[str, set[str]] = {}
        for q in acct_field_nums:
            acct_sources.setdefault(q, set()).add("qq_field")
        for q in email_qqs:
            acct_sources.setdefault(q, set()).add("qq_email")
        for q in acct_links:
            acct_sources.setdefault(q, set()).add("qq_link")

        station_rows.append({
            "domain": dom,
            "station_name": station_name,
            "tier": tier,
            "models_count": models_count,
            "qq_group_numbers": grp_nums,
            "qq_group_links": grp_links,
            "qq_account_numbers": acct_nums,
            "qq_account_links": acct_links,
            "acct_sources": acct_sources,
            "wechat": _uniq(rec.get("wechat") or [], cap=16),
            "telegram": _uniq(rec.get("telegram") or [], cap=16),
            "emails": _uniq(rec.get("emails") or [], cap=16),
            "docs_urls": _uniq(rec.get("docs_urls") or [], cap=16),
            "shop_urls": _uniq(rec.get("shop_urls") or [], cap=16),
            "notice_excerpt": str(rec.get("notice_excerpt") or "").strip(),
            "first_seen": str(rec.get("first_seen") or ""),
            "last_seen": str(rec.get("last_seen") or ""),
        })

    station_rows.sort(key=lambda r: (_TIER_SORT_ORDER.get(r["tier"], 5), -r["models_count"], r["domain"]))

    o_dir.mkdir(parents=True, exist_ok=True)
    st_csv = o_dir / "station-qq-contacts.csv"
    st_cols = [
        "domain", "station_name", "tier", "models_count",
        "qq_group_numbers", "qq_group_links", "qq_account_numbers", "qq_account_links",
        "wechat", "telegram", "emails", "docs_urls", "shop_urls",
        "notice_excerpt", "first_seen", "last_seen",
    ]
    with st_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(st_cols)
        for r in station_rows:
            w.writerow([
                r["domain"], r["station_name"], r["tier"], r["models_count"],
                "; ".join(r["qq_group_numbers"]), "; ".join(r["qq_group_links"]),
                "; ".join(r["qq_account_numbers"]), "; ".join(r["qq_account_links"]),
                "; ".join(r["wechat"]), "; ".join(r["telegram"]), "; ".join(r["emails"]),
                "; ".join(r["docs_urls"]), "; ".join(r["shop_urls"]),
                r["notice_excerpt"], r["first_seen"], r["last_seen"],
            ])

    groups_agg: dict[str, dict[str, Any]] = {}
    accts_agg: dict[str, dict[str, Any]] = {}
    for r in station_rows:
        for kind, vals in (("number", r["qq_group_numbers"]), ("link", r["qq_group_links"])):
            for g in vals:
                ent = groups_agg.setdefault(g, {
                    "kind": kind, "max_models": 0, "domains": [], "names": [], "notice": "",
                })
                ent["max_models"] = max(ent["max_models"], r["models_count"])
                ent["domains"].append(r["domain"])
                ent["names"].append(r["station_name"])
                if not ent["notice"] and r["notice_excerpt"]:
                    ent["notice"] = r["notice_excerpt"]

        all_accts = [("number", a) for a in r["qq_account_numbers"]] + [("link", a) for a in r["qq_account_links"]]
        for kind, a in all_accts:
            ent = accts_agg.setdefault(a, {
                "kind": kind, "sources": set(), "max_models": 0, "domains": [],
                "names": [], "groups": [], "wechat": [], "notice": "",
            })
            ent["sources"].update(r["acct_sources"].get(a) or ())
            ent["max_models"] = max(ent["max_models"], r["models_count"])
            ent["domains"].append(r["domain"])
            ent["names"].append(r["station_name"])
            ent["groups"].extend(r["qq_group_numbers"] or r["qq_group_links"])
            ent["wechat"].extend(r["wechat"])
            if not ent["notice"] and r["notice_excerpt"]:
                ent["notice"] = r["notice_excerpt"]

    grp_items = sorted(
        groups_agg.items(),
        key=lambda kv: (0 if kv[1]["kind"] == "number" else 1, -len(set(kv[1]["domains"])), -kv[1]["max_models"], kv[0]),
    )
    grp_csv = o_dir / "qq-groups-list.csv"
    with grp_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["qq_group", "kind", "station_count", "max_models", "domains", "station_names", "sample_notice"])
        for g, ent in grp_items:
            doms = _uniq(ent["domains"], cap=200)
            names = _uniq(ent["names"], cap=200)
            w.writerow([g, ent["kind"], len(doms), ent["max_models"], "; ".join(doms), "; ".join(names), ent["notice"]])

    acct_items = sorted(
        accts_agg.items(),
        key=lambda kv: (0 if kv[1]["kind"] == "number" else 1, -len(set(kv[1]["domains"])), -kv[1]["max_models"], kv[0]),
    )
    acct_csv = o_dir / "qq-accounts-list.csv"
    with acct_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow([
            "qq_account", "source", "station_count", "max_models",
            "domains", "station_names", "qq_groups_same_station", "wechat", "sample_notice",
        ])
        for a, ent in acct_items:
            doms = _uniq(ent["domains"], cap=200)
            names = _uniq(ent["names"], cap=200)
            grps = _uniq(ent["groups"], cap=64)
            wcs = _uniq(ent["wechat"], cap=32)
            src = "+".join(sorted(ent["sources"]))
            w.writerow([a, src, len(doms), ent["max_models"], "; ".join(doms), "; ".join(names), "; ".join(grps), "; ".join(wcs), ent["notice"]])

    grp_num_items = sorted(
        [(g, ent) for g, ent in groups_agg.items() if ent["kind"] == "number"],
        key=lambda kv: (-kv[1]["max_models"], -len(set(kv[1]["domains"])), kv[0]),
    )
    grp_txt = o_dir / "qq-group-numbers.txt"
    grp_txt.write_text("".join(f"{g}\n" for g, _ in grp_num_items), encoding="utf-8")

    acct_num_items = sorted(
        [(a, ent) for a, ent in accts_agg.items() if ent["kind"] == "number"],
        key=lambda kv: (-kv[1]["max_models"], -len(set(kv[1]["domains"])), kv[0]),
    )
    acct_txt = o_dir / "qq-account-numbers.txt"
    acct_txt.write_text("".join(f"{a}\n" for a, _ in acct_num_items), encoding="utf-8")

    return {
        "stations_with_qq": len(station_rows),
        "unique_qq_group_numbers": len(grp_num_items),
        "unique_qq_group_links": sum(1 for _, e in grp_items if e["kind"] == "link"),
        "unique_qq_account_numbers": len(acct_num_items),
        "unique_qq_account_email_only": sum(1 for _, e in acct_num_items if e["sources"] == {"qq_email"}),
        "unique_qq_account_links": sum(1 for _, e in acct_items if e["kind"] == "link"),
        "files": [str(st_csv), str(grp_csv), str(acct_csv), str(grp_txt), str(acct_txt)],
    }


def cmd_export_csv(_args: argparse.Namespace) -> None:
    sts = load_contacts(DATA)
    OPS_DIR.mkdir(parents=True, exist_ok=True)
    cols = ["domain", "first_seen", "last_seen", *CONTACT_FIELDS, "notice_excerpt"]
    with CONTACTS_CSV.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(cols)
        for d in sorted(sts):
            r = sts[d]
            w.writerow([
                d,
                r.get("first_seen") or "",
                r.get("last_seen") or "",
                *("; ".join(r.get(f) or []) for f in CONTACT_FIELDS),
                r.get("notice_excerpt") or "",
            ])
    print(f"exported {len(sts)} station contacts -> {CONTACTS_CSV}")


def cmd_export_qq(_args: argparse.Namespace) -> None:
    print(json.dumps(export_qq_datasets(DATA, OPS_DIR), ensure_ascii=False, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    hv = sub.add_parser("harvest")
    hv.add_argument("--workers", type=int, default=96)
    hv.add_argument("--timeout", type=float, default=5.0)
    hv.add_argument("--deadline", type=float, default=240.0)
    hv.add_argument("--limit", type=int, default=0)
    hv.add_argument("--only", nargs="*")
    hv.add_argument("--include-stage0", action="store_true")
    hv.set_defaults(func=cmd_harvest)

    ex = sub.add_parser("export-csv")
    ex.set_defaults(func=cmd_export_csv)

    eq = sub.add_parser("export-qq")
    eq.set_defaults(func=cmd_export_qq)

    args = ap.parse_args()
    args.func(args)
    sys.stdout.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
