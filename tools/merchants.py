"""Strict merchant claim, ownership verification, SLA enforcement & verified notice registry (stdlib only).

Data files (both strictly secret-free and audited by `tools/audit_data.py`):
- `data/merchants.json`: verified domain claims, ownership proof hashes, SLA commitments & suspension history.
- `data/merchant-notices.json`: approved/pending merchant-submitted activity, freebie, charity & maintenance notices.

Hard neutrality & anti-spoof guarantees:
1. Domain ownership MUST be proven via live SSRF-guarded machine check (`well_known_txt`, `dns_txt`, or `status_notice`).
2. Claiming/cooperation NEVER alters scores, Stage 1 B-tier caps, or ranking order.
3. Any station flagged `fake` or `suspect` by verification probes is auto-suspended, and its active notices are revoked.
4. Notice links (`cta_url`) are locked strictly to the claimed domain (or its `/site/<dom>/` radar page) with <= 30d TTL.
"""
from __future__ import annotations

import argparse
import hashlib
import http.client
import json
import re
import secrets
import sys
import urllib.error
import urllib.parse
import urllib.request
from datetime import datetime, timedelta, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
DATA = ROOT / "data"

if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import psl  # noqa: E402
import refresh as R  # noqa: E402
import shots_panel as SHP  # noqa: E402
import verifications as V  # noqa: E402
import verify_model as VM  # noqa: E402

CST = timezone(timedelta(hours=8))

MERCHANTS_FILE = DATA / "merchants.json"
NOTICES_FILE = DATA / "merchant-notices.json"

PROOF_METHODS: tuple[str, ...] = ("well_known_txt", "dns_txt", "status_notice")
MERCHANT_STATUSES: tuple[str, ...] = ("pending", "verified", "suspended", "revoked")
MERCHANT_TIERS: tuple[str, ...] = ("claimed", "probe_partner", "verified_sponsor")
USAGE_TIER_LABELS: dict[str, str] = {
    "lt_1m": "日均 < 100 万 Token",
    "1m_50m": "日均 100 万 – 5,000 万 Token",
    "50m_500m": "日均 5,000 万 – 5 亿 Token",
    "gt_500m": "日均 5 亿+ Token（高并发大站）",
}
NOTICE_KINDS: tuple[str, ...] = ("promo", "free", "charity", "maintenance")
NOTICE_STATUSES: tuple[str, ...] = ("pending_review", "approved", "rejected", "expired", "revoked")

MAX_ACTIVE_NOTICES_PER_MERCHANT = 2
MAX_NOTICE_TTL_DAYS = 30
MAX_RESPONSE_BYTES = 32768

SECRET_LEAK_RE = re.compile(r"sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}")
MISLEADING_CLAIM_RE = re.compile(
    r"(?:唯一官方|唯一正版|官方授权|全网第一|全网最低|100%\s*保真|绝对不降智|稳赚|代刷|破解)",
    re.I,
)
PROMO_NEG_RE = re.compile(
    r"暂停.{0,6}注册|关闭.{0,6}注册|停止注册|停服|下线|维护|故障|涨价|价格上调|风控收紧|封号|违规|跑路|"
    r"恢复原价|倍率翻倍|价格翻倍|停止.{0,6}优惠|优惠.{0,6}结束|discount.{0,18}end|resume.{0,18}original\s+price",
    re.I,
)
_DOMAIN_LABEL_RE = re.compile(r"^[a-z0-9](?:[a-z0-9-]{0,61}[a-z0-9])?$")


class _NoRedirectHandler(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, req, fp, code, msg, headers, newurl):  # noqa: D401, ARG002
        return None


def normalize_public_domain(raw: Any) -> str | None:
    """Strictly normalize a public domain name (rejects IPs, local/private hosts, ports, userinfo)."""
    s = str(raw or "").strip().lower()
    if s.startswith(("https://", "http://")):
        sp = urllib.parse.urlsplit(s)
        if sp.port and sp.port != 443:
            return None
        if sp.username or sp.password:
            return None
        s = (sp.hostname or "").strip().lower()
    else:
        s = s.split("/")[0].split("?")[0].split("#")[0]
        if ":" in s or "@" in s:
            return None
    s = s.rstrip(".")
    if not s or len(s) > 253 or "." not in s or VM.is_blocked_host(s):
        return None
    labels = s.split(".")
    if any(not _DOMAIN_LABEL_RE.match(lbl) for lbl in labels):
        return None
    return s


def _domain_matches_claim(host: str, claimed_domain: str) -> bool:
    h = host.lower().rstrip(".")
    c = claimed_domain.lower().rstrip(".")
    if h == c or h.endswith("." + c):
        return True
    if not psl.shared_host_of(c):
        return psl.registrable_root(h) == psl.registrable_root(c)
    return False


def is_safe_notice_cta(cta_url: Any, claimed_domain: str) -> str | None:
    """Validate & normalize notice target URL (restricted strictly to claimed domain or `/site/<dom>/`)."""
    s = str(cta_url or "").strip()
    dom = normalize_public_domain(claimed_domain)
    if not dom:
        return None
    if not s:
        return f"/site/{dom}/"
    if any(ch.isspace() for ch in s):
        return None
    low = s.lower()
    if "javascript:" in low or "data:" in low or s.startswith("//"):
        return None
    if s.startswith(f"/site/{dom}/") and len(s) <= 200:
        return s
    if s.startswith("https://"):
        sp = urllib.parse.urlsplit(s)
        if sp.username or sp.password or (sp.port and sp.port != 443):
            return None
        host = normalize_public_domain(sp.hostname or "")
        if host and _domain_matches_claim(host, dom):
            return s[:260]
    return None


def _parse_iso(raw: Any) -> datetime | None:
    s = str(raw or "").strip()
    if not s:
        return None
    try:
        dt = datetime.fromisoformat(s.replace("Z", "+00:00"))
        if dt.tzinfo is None:
            dt = dt.replace(tzinfo=timezone.utc)
        return dt.astimezone(timezone.utc)
    except ValueError:
        return None


def load_merchants(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    p = (Path(data_dir) / "merchants.json") if data_dir is not None else MERCHANTS_FILE
    if not p.is_file():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return {}
    raw = doc.get("merchants") if isinstance(doc, dict) else {}
    if not isinstance(raw, dict):
        return {}
    out: dict[str, dict[str, Any]] = {}
    for k, v in raw.items():
        if not isinstance(v, dict):
            continue
        dom = str(k).lower()
        rec = dict(v)
        if not rec.get("domain"):
            rec["domain"] = dom
        out[dom] = rec
    return out


def save_merchants(merchants: dict[str, dict[str, Any]], data_dir: Path | None = None) -> Path:
    p = (Path(data_dir) / "merchants.json") if data_dir is not None else MERCHANTS_FILE
    p.parent.mkdir(parents=True, exist_ok=True)
    doc = {
        "schema_version": 1,
        "updated_at": R.now_iso(),
        "count": len(merchants),
        "verified_count": sum(1 for v in merchants.values() if v.get("status") == "verified"),
        "merchants": {k: merchants[k] for k in sorted(merchants)},
    }
    p.write_text(json.dumps(doc, ensure_ascii=False, indent=2, sort_keys=True), encoding="utf-8")
    return p


def load_merchant_notices(data_dir: Path | None = None) -> list[dict[str, Any]]:
    p = (Path(data_dir) / "merchant-notices.json") if data_dir is not None else NOTICES_FILE
    if not p.is_file():
        return []
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    raw = doc.get("notices") if isinstance(doc, dict) else []
    return [x for x in raw if isinstance(x, dict)] if isinstance(raw, list) else []


def save_merchant_notices(notices: list[dict[str, Any]], data_dir: Path | None = None) -> Path:
    p = (Path(data_dir) / "merchant-notices.json") if data_dir is not None else NOTICES_FILE
    p.parent.mkdir(parents=True, exist_ok=True)
    ordered = sorted(notices, key=lambda n: (str(n.get("reviewed_at") or n.get("starts_at") or ""), str(n.get("id") or "")), reverse=True)
    doc = {
        "schema_version": 1,
        "updated_at": R.now_iso(),
        "count": len(ordered),
        "approved_count": sum(1 for n in ordered if n.get("status") == "approved"),
        "notices": ordered,
    }
    p.write_text(json.dumps(doc, ensure_ascii=False, indent=2), encoding="utf-8")
    return p


def expected_claim_marker(domain: str, challenge_code: str) -> str:
    dom = normalize_public_domain(domain) or str(domain).strip().lower()
    code = re.sub(r"[^A-Za-z0-9._-]", "", str(challenge_code or "").strip())
    return f"agentied-claim={dom}:{code}"


def _safe_https_get(url: str, *, ua: str, accept: str = "text/plain,application/json,*/*", timeout: float = 8.0) -> tuple[int, str, str]:
    R._get_opener()
    opener = urllib.request.build_opener(
        urllib.request.HTTPSHandler(context=R._SSL_CTX),
        _NoRedirectHandler(),
    )
    req = urllib.request.Request(url, headers={"User-Agent": ua, "Accept": accept})
    try:
        with opener.open(req, timeout=timeout) as r:
            body = r.read(MAX_RESPONSE_BYTES).decode("utf-8", "replace")
            return r.status, body, ""
    except urllib.error.HTTPError as e:
        if 300 <= e.code < 400:
            return e.code, "", "redirect_blocked"
        return e.code, "", f"HTTP {e.code}"
    except (urllib.error.URLError, http.client.HTTPException, OSError, TimeoutError) as e:
        return 0, "", type(e).__name__


def verify_ownership(
    domain: str,
    method: str,
    challenge_code: str,
    *,
    ua: str = "RelayPriceBot/1.0 (+https://agentied.work/merchant/)",
    timeout: float = 8.0,
    fetcher: Any = None,
) -> tuple[bool, dict[str, Any]]:
    """Verify domain ownership using SSRF-safe live lookup (`well_known_txt` / `dns_txt` / `status_notice`)."""
    dom = normalize_public_domain(domain)
    if not dom:
        return False, {"method": method, "reason": "invalid_or_blocked_domain"}
    if method not in PROOF_METHODS:
        return False, {"method": method, "reason": f"unsupported_method:{method}"}
    clean_code = re.sub(r"[^A-Za-z0-9._-]", "", str(challenge_code or "").strip())
    if len(clean_code) < 8:
        return False, {"method": method, "reason": "challenge_code_too_short"}
    marker = expected_claim_marker(dom, clean_code)
    token_sha = hashlib.sha256(marker.encode("utf-8")).hexdigest()
    get_fn = fetcher or (lambda u, acc="text/plain,application/json,*/*": _safe_https_get(u, ua=ua, accept=acc, timeout=timeout))
    now_iso = R.now_iso()

    if method == "well_known_txt":
        ev_url = f"https://{dom}/.well-known/agentied-verify.txt"
        st, body, err = get_fn(ev_url)
        matched = (st == 200) and (marker in (body or ""))
        return matched, {
            "method": method,
            "evidence_url": ev_url,
            "token_sha256": token_sha,
            "http_status": st,
            "verified_at": now_iso if matched else "",
            "reason": "matched" if matched else (err or f"marker_not_found_http_{st}"),
        }

    if method == "dns_txt":
        qname = urllib.parse.quote(f"_agentied-verify.{dom}", safe="")
        ev_url = f"https://cloudflare-dns.com/dns-query?name={qname}&type=TXT"
        st, body, err = get_fn(ev_url, "application/dns-json")
        matched = False
        if st == 200 and body:
            try:
                j = json.loads(body)
                for ans in j.get("Answer") or []:
                    if isinstance(ans, dict) and ans.get("type") == 16:
                        txt = str(ans.get("data") or "").replace('"', "")
                        if marker in txt:
                            matched = True
                            break
            except ValueError:
                err = "invalid_dns_json"
        return matched, {
            "method": method,
            "evidence_url": f"dns://_agentied-verify.{dom}",
            "token_sha256": token_sha,
            "http_status": st,
            "verified_at": now_iso if matched else "",
            "reason": "matched" if matched else (err or "dns_txt_marker_not_found"),
        }

    # status_notice: check public /api/status & /api/v1/settings/public announcement/notice text
    for path in ("/api/status", "/api/v1/settings/public"):
        ev_url = f"https://{dom}{path}"
        st, body, err = get_fn(ev_url, "application/json")
        if st == 200 and body:
            try:
                j = json.loads(body)
                d = j.get("data") if isinstance(j, dict) and isinstance(j.get("data"), dict) else j
                if isinstance(d, dict):
                    hay = "\n".join(str(d.get(k) or "") for k in ("notice", "announcement", "footer_html", "site_subtitle", "system_name", "site_name", "custom_footer"))
                    if marker in hay:
                        return True, {
                            "method": method,
                            "evidence_url": ev_url,
                            "token_sha256": token_sha,
                            "http_status": st,
                            "verified_at": now_iso,
                            "reason": "matched",
                        }
            except ValueError:
                pass
    return False, {
        "method": method,
        "evidence_url": f"https://{dom}/api/status",
        "token_sha256": token_sha,
        "http_status": 0,
        "verified_at": "",
        "reason": "status_notice_marker_not_found",
    }


def validate_notice_payload(
    merchant: dict[str, Any] | None,
    raw_notice: dict[str, Any],
    existing_notices: list[dict[str, Any]],
    *,
    verif_map: dict[str, dict[str, Any]] | None = None,
    now: datetime | None = None,
) -> tuple[bool, dict[str, Any] | str]:
    """Enforce strict merchant eligibility, text hygiene, CTA lock, quota & <=30d TTL for notices."""
    if not isinstance(merchant, dict):
        return False, "merchant_not_claimed"
    dom = normalize_public_domain(merchant.get("domain"))
    if not dom:
        return False, "invalid_merchant_domain"
    if merchant.get("status") != "verified":
        return False, f"merchant_status_{merchant.get('status') or 'unverified'}"
    vr = (verif_map or {}).get(dom)
    verdict = str((vr or {}).get("verdict") or "").lower()
    if verdict in ("fake", "suspect", "downgraded"):
        return False, f"blocked_by_verification_verdict:{verdict}"

    kind = str(raw_notice.get("kind") or "").strip().lower()
    if kind not in NOTICE_KINDS:
        return False, f"invalid_kind:{kind}"

    raw_title = str(raw_notice.get("title") or "")
    raw_sum = str(raw_notice.get("summary") or "")
    if SECRET_LEAK_RE.search(raw_title) or SECRET_LEAK_RE.search(raw_sum):
        return False, "secret_like_token_forbidden"
    if MISLEADING_CLAIM_RE.search(raw_title + " " + raw_sum):
        return False, "misleading_marketing_claim_forbidden"
    if kind in ("promo", "free", "charity") and PROMO_NEG_RE.search(raw_title + " " + raw_sum):
        return False, "negative_shutdown_or_hike_text_mismatch"

    title = SHP.sanitize_public_text(raw_title, 60)
    summary = SHP.sanitize_public_text(raw_sum, 160)
    if len(title) < 4:
        return False, "title_too_short_min_4"
    if len(summary) < 8:
        return False, "summary_too_short_min_8"

    cta_url = is_safe_notice_cta(raw_notice.get("cta_url"), dom)
    if not cta_url:
        return False, "cta_url_must_match_claimed_domain"

    now_dt = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    starts_dt = _parse_iso(raw_notice.get("starts_at")) or now_dt
    expires_dt = _parse_iso(raw_notice.get("expires_at"))
    if expires_dt is None:
        days = min(MAX_NOTICE_TTL_DAYS, max(1, int(raw_notice.get("days") or 14)))
        expires_dt = starts_dt + timedelta(days=days)
    if expires_dt <= starts_dt:
        return False, "expires_at_must_be_after_starts_at"
    if (expires_dt - starts_dt).total_seconds() > MAX_NOTICE_TTL_DAYS * 86400 + 60:
        return False, f"ttl_exceeds_{MAX_NOTICE_TTL_DAYS}_days"
    if expires_dt <= now_dt:
        return False, "notice_already_expired"

    active_count = sum(
        1
        for n in existing_notices
        if n.get("domain") == dom
        and n.get("status") == "approved"
        and (_parse_iso(n.get("expires_at")) or now_dt) > now_dt
        and str(n.get("id") or "") != str(raw_notice.get("id") or "")
    )
    if active_count >= MAX_ACTIVE_NOTICES_PER_MERCHANT:
        return False, f"active_notice_limit_{MAX_ACTIVE_NOTICES_PER_MERCHANT}_reached"

    nid = str(raw_notice.get("id") or "").strip()
    if not nid:
        nid = "mn_" + hashlib.sha1(f"{dom}:{kind}:{title}:{starts_dt.isoformat()}".encode("utf-8")).hexdigest()[:10]
    status = str(raw_notice.get("status") or "pending_review").strip().lower()
    if status not in NOTICE_STATUSES:
        status = "pending_review"

    return True, {
        "id": nid,
        "domain": dom,
        "kind": kind,
        "title": title,
        "summary": summary,
        "cta_url": cta_url,
        "starts_at": starts_dt.replace(microsecond=0).isoformat(),
        "expires_at": expires_dt.replace(microsecond=0).isoformat(),
        "status": status,
        "created_at": str(raw_notice.get("created_at") or now_dt.replace(microsecond=0).isoformat()),
        "reviewed_at": str(raw_notice.get("reviewed_at") or ""),
    }


def reconcile_merchants(
    data_dir: Path | None = None,
    *,
    verif_map: dict[str, dict[str, Any]] | None = None,
    now: datetime | None = None,
    write: bool = True,
) -> dict[str, Any]:
    """Enforce zero-tolerance circuit breakers: suspend `fake`/`suspect` merchants & expire/revoke notices."""
    root_data = data_dir or DATA
    now_dt = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    now_iso = now_dt.replace(microsecond=0).isoformat()
    verif_map = verif_map if verif_map is not None else V.load_latest(root_data)
    merchants = load_merchants(root_data)
    notices = load_merchant_notices(root_data)

    suspended_now: list[str] = []
    revoked_notices = 0
    expired_notices = 0

    for dom, m in merchants.items():
        if not m.get("domain"):
            m["domain"] = dom
        vr = verif_map.get(dom)
        verdict = str((vr or {}).get("verdict") or "").lower()
        if verdict in ("fake", "suspect") and m.get("status") != "suspended":
            m["status"] = "suspended"
            m["suspend_reason"] = f"auto_suspended_verdict:{verdict}"
            m.setdefault("violations", []).append({
                "ts": now_iso,
                "code": f"verdict_{verdict}",
                "detail": str((vr or {}).get("summary") or f"verification verdict={verdict}")[:160],
            })
            suspended_now.append(dom)

    for n in notices:
        if n.get("status") != "approved":
            continue
        dom = str(n.get("domain") or "").lower()
        m = merchants.get(dom)
        vr = verif_map.get(dom)
        verdict = str((vr or {}).get("verdict") or "").lower()
        if not m or m.get("status") != "verified" or verdict in ("fake", "suspect", "downgraded"):
            n["status"] = "revoked"
            n["reviewed_at"] = now_iso
            n["reject_reason"] = f"auto_revoked:{verdict or (m or {}).get('status') or 'unclaimed'}"
            revoked_notices += 1
            continue
        exp = _parse_iso(n.get("expires_at"))
        if exp is None or exp <= now_dt:
            n["status"] = "expired"
            expired_notices += 1

    if write and (suspended_now or revoked_notices or expired_notices):
        save_merchants(merchants, root_data)
        save_merchant_notices(notices, root_data)

    return {
        "merchants_total": len(merchants),
        "verified_merchants": sum(1 for m in merchants.values() if m.get("status") == "verified"),
        "suspended_merchants": sum(1 for m in merchants.values() if m.get("status") == "suspended"),
        "auto_suspended_this_run": suspended_now,
        "approved_notices": sum(1 for n in notices if n.get("status") == "approved"),
        "revoked_notices": revoked_notices,
        "expired_notices": expired_notices,
    }


def active_notices_for_deals(
    data_dir: Path | None = None,
    *,
    merchants: dict[str, dict[str, Any]] | None = None,
    notices: list[dict[str, Any]] | None = None,
    verif_map: dict[str, dict[str, Any]] | None = None,
    stations: dict[str, dict[str, Any]] | None = None,
    now: datetime | None = None,
) -> list[dict[str, Any]]:
    """Return active, non-suspended, verified merchant notices safe for `deals_feed` & station cards."""
    root_data = data_dir or DATA
    now_dt = (now or datetime.now(timezone.utc)).astimezone(timezone.utc)
    merchants = merchants if merchants is not None else load_merchants(root_data)
    notices = notices if notices is not None else load_merchant_notices(root_data)
    verif_map = verif_map if verif_map is not None else {}
    stations = stations if stations is not None else {}

    kind_map = {
        "charity": ("charity", "charity", "认领 · 公益"),
        "free": ("free", "free", "认领 · 免费"),
        "promo": ("promo", "promo", "认领 · 活动"),
        "maintenance": ("promo", "promo", "认领 · 公告"),
    }
    out: list[dict[str, Any]] = []
    seen_per_dom: dict[str, int] = {}
    for n in notices:
        if n.get("status") != "approved":
            continue
        dom = normalize_public_domain(n.get("domain"))
        if not dom:
            continue
        m = merchants.get(dom)
        if not isinstance(m, dict) or m.get("status") != "verified":
            continue
        vr = verif_map.get(dom)
        verdict = str((vr or {}).get("verdict") or "").lower()
        if verdict in ("fake", "suspect", "downgraded"):
            continue
        st_dt = _parse_iso(n.get("starts_at"))
        ex_dt = _parse_iso(n.get("expires_at"))
        if st_dt and st_dt > now_dt:
            continue
        if not ex_dt or ex_dt <= now_dt:
            continue
        if seen_per_dom.get(dom, 0) >= MAX_ACTIVE_NOTICES_PER_MERCHANT:
            continue
        cta = is_safe_notice_cta(n.get("cta_url"), dom)
        if not cta:
            continue
        kind = str(n.get("kind") or "promo").lower()
        cat, tab, tag = kind_map.get(kind, ("promo", "promo", "认领 · 活动"))
        st_obj = stations.get(dom) or {}
        name = SHP.sanitize_public_text(st_obj.get("display_name") or m.get("brand_name") or dom, 32) or dom
        sc = st_obj.get("score")
        grade = str(getattr(sc, "grade", sc.get("grade") if isinstance(sc, dict) else "B") if sc else "—")
        score_v = float(getattr(sc, "total", sc.get("total") if isinstance(sc, dict) else 0.0) if sc else 0.0)
        date_s = (st_dt or now_dt).astimezone(CST).strftime("%Y-%m-%d")
        title = SHP.sanitize_public_text(n.get("title") or "", 60)
        summary = SHP.sanitize_public_text(n.get("summary") or "", 160)
        if not title or SECRET_LEAK_RE.search(title + " " + summary):
            continue
        seen_per_dom[dom] = seen_per_dom.get(dom, 0) + 1
        out.append({
            "id": str(n.get("id") or hashlib.sha1(f"m:{dom}:{title}".encode()).hexdigest()[:10]),
            "cat": cat,
            "tab": tab,
            "tag": tag,
            "domain": dom,
            "name": name,
            "grade": grade,
            "score": round(score_v, 1),
            "verified": bool(verdict in ("authentic", "verified_live")),
            "verified_merchant": True,
            "merchant_tier": str(m.get("tier") or "claimed"),
            "date": date_s,
            "expires_at": ex_dt.astimezone(CST).strftime("%Y-%m-%d"),
            "title": title,
            "summary": summary,
            "href": f"/site/{urllib.parse.quote(dom, safe='.-_')}/",
            "cta_url": cta,
        })
    return out


def cmd_verify_claim(args: argparse.Namespace) -> None:
    dom = normalize_public_domain(args.domain)
    if not dom:
        sys.exit(f"invalid or blocked domain: {args.domain}")
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "RelayPriceBot/1.0"
    ok, proof = verify_ownership(dom, args.method, args.code, ua=ua, timeout=args.timeout)
    if not ok:
        print(json.dumps({"ok": False, "domain": dom, "proof": proof}, ensure_ascii=False, indent=2))
        sys.exit(1)

    merchants = load_merchants()
    now_iso = R.now_iso()
    cur = merchants.get(dom) or {}
    status = "verified" if args.approve else str(cur.get("status") or "pending")
    if cur.get("status") == "suspended" and not args.unsuspend:
        sys.exit(f"{dom} is currently suspended; pass --unsuspend only after remediation verification")
    tier = args.tier if args.tier in MERCHANT_TIERS else "claimed"
    usage_tier = str(getattr(args, "usage_tier", "") or "").strip()
    if usage_tier not in USAGE_TIER_LABELS:
        usage_tier = str(cur.get("daily_usage_tier") or "")
        if usage_tier not in USAGE_TIER_LABELS:
            usage_tier = ""
    raw_status_url = str(getattr(args, "status_url", "") or "").strip()
    pub_status_url = is_safe_notice_cta(raw_status_url, dom) if raw_status_url else ""
    if not pub_status_url and not raw_status_url:
        pub_status_url = str(cur.get("public_status_url") or "")
    if pub_status_url and not pub_status_url.startswith("https://"):
        pub_status_url = ""
    pub_contact = {
        k: SHP.sanitize_public_text(v, 80)
        for k, v in (("qq_group", args.qq or ""), ("telegram", args.tg or ""), ("support_url", args.support_url or ""))
        if str(v or "").strip()
    }
    merchants[dom] = {
        "domain": dom,
        "brand_name": SHP.sanitize_public_text(args.brand or cur.get("brand_name") or dom, 40) or dom,
        "status": status,
        "tier": tier,
        "official_url": f"https://{dom}/",
        "daily_usage_tier": usage_tier,
        "public_status_url": pub_status_url,
        "public_contact": pub_contact or cur.get("public_contact") or {},
        "ownership_proof": proof,
        "sla": {
            "no_tamper_pledge": bool(args.no_tamper_pledge),
            "open_readonly_pricing": bool(args.open_pricing),
            "probe_key_submitted": bool(args.probe_key),
            "pledge_accepted_at": now_iso,
        },
        "violations": cur.get("violations") or [],
        "suspend_reason": "" if status == "verified" else str(cur.get("suspend_reason") or ""),
    }
    save_merchants(merchants)
    print(json.dumps({"ok": True, "merchant": merchants[dom]}, ensure_ascii=False, indent=2))


def cmd_publish_notice(args: argparse.Namespace) -> None:
    dom = normalize_public_domain(args.domain)
    if not dom:
        sys.exit(f"invalid domain: {args.domain}")
    merchants = load_merchants()
    notices = load_merchant_notices()
    verif_map = V.load_latest(DATA)
    raw = {
        "kind": args.kind,
        "title": args.title,
        "summary": args.summary,
        "cta_url": args.cta_url or f"/site/{dom}/",
        "days": args.days,
        "status": "approved" if args.approve else "pending_review",
        "reviewed_at": R.now_iso() if args.approve else "",
    }
    ok, res = validate_notice_payload(merchants.get(dom), raw, notices, verif_map=verif_map)
    if not ok or not isinstance(res, dict):
        print(json.dumps({"ok": False, "reason": res}, ensure_ascii=False, indent=2))
        sys.exit(1)
    notices.insert(0, res)
    save_merchant_notices(notices)
    print(json.dumps({"ok": True, "notice": res}, ensure_ascii=False, indent=2))


def cmd_reconcile(_args: argparse.Namespace) -> None:
    res = reconcile_merchants()
    print(json.dumps(res, ensure_ascii=False, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)

    vc = sub.add_parser("verify-claim", help="machine-verify station ownership and record claim")
    vc.add_argument("--domain", required=True)
    vc.add_argument("--method", choices=PROOF_METHODS, default="well_known_txt")
    vc.add_argument("--code", required=True, help="challenge nonce placed on domain/DNS/status")
    vc.add_argument("--brand", default="")
    vc.add_argument("--tier", choices=MERCHANT_TIERS, default="claimed")
    vc.add_argument("--qq", default="")
    vc.add_argument("--tg", default="")
    vc.add_argument("--support-url", default="")
    vc.add_argument("--usage-tier", default="", help="self-reported daily usage tier (lt_1m|1m_50m|50m_500m|gt_500m)")
    vc.add_argument("--status-url", default="", help="same-domain HTTPS public status/monitor URL")
    vc.add_argument("--open-pricing", action="store_true")
    vc.add_argument("--probe-key", action="store_true")
    vc.add_argument("--no-tamper-pledge", action="store_true")
    vc.add_argument("--approve", action="store_true")
    vc.add_argument("--unsuspend", action="store_true")
    vc.add_argument("--timeout", type=float, default=8.0)
    vc.set_defaults(func=cmd_verify_claim)

    pn = sub.add_parser("publish-notice", help="validate and record a merchant activity/maintenance notice")
    pn.add_argument("--domain", required=True)
    pn.add_argument("--kind", choices=NOTICE_KINDS, default="promo")
    pn.add_argument("--title", required=True)
    pn.add_argument("--summary", required=True)
    pn.add_argument("--cta-url", default="")
    pn.add_argument("--days", type=int, default=14)
    pn.add_argument("--approve", action="store_true")
    pn.set_defaults(func=cmd_publish_notice)

    rc = sub.add_parser("reconcile", help="auto-suspend fake/suspect merchants & expire/revoke stale notices")
    rc.set_defaults(func=cmd_reconcile)

    args = ap.parse_args()
    args.func(args)


if __name__ == "__main__":
    main()
