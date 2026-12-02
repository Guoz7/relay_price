"""Capture timestamped, privacy-redacted WebP preview screenshots + public notices for relay stations.

Design goals:
- Never bypass CAPTCHA, Turnstile, or WAF challenges: challenge/login-gated pages are skipped cleanly.
- Always apply DOM privacy redaction before capturing (emails, API keys, JWTs, balances, invite codes).
- Save compact 1280x800 WebP screenshots under `data/shots/<domain>/<kind>.webp` and write metadata into
  `data/shots/manifest.json` so `build.py` (and Stage 0 Functions / future R2 hosting) can render a
  read-only "站内实拍快照 + 公告/分组透视" preview without requiring visitors to register.
"""
from __future__ import annotations

import argparse
import concurrent.futures
import html as html_mod
import io
import json
import re
import subprocess
import sys
import urllib.request
from datetime import datetime, timezone
from pathlib import Path
from typing import Any, Sequence

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
SHOTS_DIR = DATA / "shots"
MANIFEST_PATH = SHOTS_DIR / "manifest.json"
DEFAULT_UA = "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/134.0.0.0 Safari/537.36"

VIEWPORT = {"width": 1280, "height": 800}

PILOT_DOMAINS: tuple[str, ...] = (
    # Gemini & flagship candidates recently audited + top high-score stations
    "logitstoken.com",
    "starlinkaisite.com",
    "router.xiu.ai",
    "aiberm.com",
    "api.laozhang.ai",
    "api.apiyi.com",
    "dmxapi.com",
    "poloai.top",
    "api.yuboar.com",
    "api.kksj.org",
    "chatapi.nloli.xyz",
    "aixyushi.com",
    "allgpt.xianyuw.cn",
    "chatfire.cn",
    "api.lingyaai.cn",
    "api.nyxos.shop",
    "cloud.yiyongai.cn",
    "packyapi.com",
    "yomiapi.com",
    "api.dzzi.ai",
    "origin.modelflare.dev",
    "aipipe.pro",
    "quickrouter.ai",
    "moeapi.cloud",
    "foxrouter.org",
    "9527.codes",
    "zz.ai-wx.cn",
    "new.iqach.top",
    "api.nekoapi.com",
    "kfcv50.link",
)

CHALLENGE_RE = re.compile(
    r"just a moment|attention required|checking your browser|verify you are human|"
    r"cf-turnstile|cloudflare.*ray id|access denied|403 forbidden|502 bad gateway|503 service|"
    r"请稍候|人机验证|安全检查|正在验证您是否是真人",
    re.I,
)
LOGIN_WALL_RE = re.compile(
    r"(?:用户登录|账号登录|登录账号|sign in|log in).{0,120}(?:密码|password|验证码|注册)",
    re.I | re.S,
)
PRICING_SIGNAL_RE = re.compile(
    r"(?:claude|gpt-|deepseek|gemini|qwen|glm|模型广场|模型列表|模型名称|输入价格|输出价格|倍率|按量|按次|pricing|models|1M\s*token)",
    re.I,
)

LOGIN_PATH_RE = re.compile(r"/(?:login|signin|sign-in|register|signup|auth)(?:[/?#]|$)", re.I)
PRICE_EVIDENCE_RE = re.compile(
    r"(?:[¥￥$]\s*\d+(?:\.\d+)?|\d+(?:\.\d+)?\s*/\s*1[MmKk]|×\s*\d+(?:\.\d+)?|\b\d+(?:\.\d+)?x\b|"
    r"按量计费|按次计费|输入价格|输出价格|缓存读取|模型倍率|分组倍率|每百万|MODEL PRICE|Pay as you go|USD per 1M|¥\s*/\s*1M)",
    re.I,
)

EMAIL_RE = re.compile(r"\b[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\.[A-Za-z]{2,}\b")
SECRET_RE = re.compile(r"\b(?:sk-[A-Za-z0-9_-]{12,}|eyJ[A-Za-z0-9_-]{16,}\.[A-Za-z0-9_-]{10,}|Bearer\s+[A-Za-z0-9._-]{16,})\b")
TAG_RE = re.compile(r"<[^>]+>")
MD_LINK_RE = re.compile(r"\[([^\]]+)\]\([^)]+\)")
URL_QUERY_RE = re.compile(r"https?://\S+", re.I)

DISMISS_MODAL_JS = """() => {
  const exactDismiss = ['今日不再提示', '不再提示', '不再显示', '我知道了', '知道了', '跳过', 'Skip', "Don't show again", 'Got it', 'Dismiss'];
  const modalTexts = [...exactDismiss, '关闭', '确定', 'Close', 'OK', '×'];
  const btns = Array.from(document.querySelectorAll('button, [role="button"], .semi-modal-close, .ant-modal-close, [aria-label="Close"], [aria-label="close"], a, span'));
  let clicked = 0;
  for (const b of btns) {
    if (!b.offsetParent) continue;
    const tag = (b.tagName || '').toUpperCase();
    const t = (b.innerText || b.getAttribute('aria-label') || '').trim();
    if (!t || t.length > 28) continue;
    const cls = String(b.className || '');
    const inModal = !!b.closest('[role="dialog"], .semi-modal, .ant-modal, .modal, [class*="modal"], [class*="dialog"], [class*="popover"], [class*="tour"], [class*="guide"]');
    const isInteractive = tag === 'BUTTON' || b.getAttribute('role') === 'button' || /modal-close/i.test(cls);
    if (exactDismiss.some(k => t === k) || (inModal && isInteractive && (modalTexts.some(k => t === k || t.includes(k)) || /close/i.test(cls))) || /modal-close/i.test(cls)) {
      try { b.click(); clicked++; } catch (e) {}
    }
  }
  return clicked;
}"""

CLICK_PRICING_NAV_JS = """() => {
  const labels = ['模型广场', '查看定价', '模型价格', '价格表', '模型列表', 'Pricing', 'Models & pricing', 'Models'];
  const els = Array.from(document.querySelectorAll('a, button, [role="menuitem"]')).filter(el => el.offsetParent !== null);
  for (const lbl of labels) {
    for (const el of els) {
      const t = (el.innerText || '').trim();
      if (t === lbl || (lbl.length >= 4 && t.includes(lbl) && t.length <= 14)) {
        try { el.click(); return t; } catch (e) {}
      }
    }
  }
  return '';
}"""

REDACT_DOM_JS = """(strictAuth) => {
  const emailRe = /[A-Za-z0-9._%+-]+@[A-Za-z0-9.-]+\\.[A-Za-z]{2,}/g;
  const secretRe = /\\b(?:sk-[A-Za-z0-9_-]{10,}|eyJ[A-Za-z0-9_-]{12,}\\.[A-Za-z0-9_-]{10,})\\b/g;
  const walker = document.createTreeWalker(document.body, NodeFilter.SHOW_TEXT);
  const nodes = [];
  let n;
  while ((n = walker.nextNode())) nodes.push(n);
  let redacted = 0;
  for (const tn of nodes) {
    const v = tn.nodeValue;
    if (!v) continue;
    let nv = v.replace(secretRe, 'sk-***REDACTED***');
    if (strictAuth || emailRe.test(nv)) {
      nv = nv.replace(emailRe, '***@***');
    }
    if (nv !== v) { tn.nodeValue = nv; redacted++; }
  }
  if (strictAuth) {
    const sensitiveSel = '[class*="avatar"], [class*="user-name"], [class*="username"], [class*="balance"], [class*="quota"], [data-testid*="user"]';
    for (const el of document.querySelectorAll(sensitiveSel)) {
      el.style.filter = 'blur(6px)';
      redacted++;
    }
  }
  return redacted;
}"""


def sanitize_text(raw: Any, limit: int = 200) -> str:
    """Strip HTML, secrets, emails, and noisy markdown formatting into clean plain text."""
    s = str(raw or "")
    if not s:
        return ""
    s = html_mod.unescape(s)
    s = MD_LINK_RE.sub(r"\1", s)
    s = TAG_RE.sub(" ", s)
    s = SECRET_RE.sub("[已脱敏]", s)
    s = EMAIL_RE.sub("[已脱敏]", s)
    s = URL_QUERY_RE.sub("", s)
    s = re.sub(r"[#>*`~_]+", " ", s)
    s = re.sub(r"\s+", " ", s).strip()
    if len(s) > limit:
        s = s[: limit - 1].rstrip() + "…"
    return s


def extract_announcements(status_data: dict[str, Any] | None, limit: int = 3) -> list[dict[str, str]]:
    """Extract up to `limit` clean, secret-free announcements from /api/status."""
    if not isinstance(status_data, dict):
        return []
    ann = status_data.get("announcements")
    if not isinstance(ann, list):
        return []
    items: list[tuple[str, dict[str, str]]] = []
    for it in ann:
        if not isinstance(it, dict):
            continue
        title = sanitize_text(it.get("title") or "", 80)
        excerpt = sanitize_text(it.get("content") or "", 180)
        if not title and not excerpt:
            continue
        pd = str(it.get("publishDate") or it.get("publish_date") or "").strip()
        m_dt = re.match(r"^(20[2-3]\d-\d{2}-\d{2})", pd)
        dt = m_dt.group(1) if m_dt else ""
        kind = str(it.get("type") or "info").lower()
        if kind not in ("warning", "danger", "error", "success", "info", "ongoing"):
            kind = "info"
        items.append((dt, {"date": dt, "title": title or excerpt[:48], "excerpt": excerpt, "type": kind}))
    items.sort(key=lambda pair: pair[0], reverse=True)
    return [obj for _, obj in items[:limit]]


def _fetch_json(url: str, timeout: float = 12.0) -> dict[str, Any] | None:
    try:
        req = urllib.request.Request(url, headers={"User-Agent": DEFAULT_UA, "Accept": "application/json"})
        with urllib.request.urlopen(req, timeout=timeout) as r:
            raw = r.read(2_000_000)
        obj = json.loads(raw)
        return obj if isinstance(obj, dict) else None
    except Exception:
        return None


HAS_PASSWORD_JS = """() => Array.from(document.querySelectorAll('input[type="password"]')).some(el => el.offsetParent !== null)"""


def _is_challenge_or_blank(
    title: str,
    text: str,
    kind: str,
    url: str = "",
    has_password: bool = False,
) -> str | None:
    combined = f"{title}\n{text[:1500]}"
    if CHALLENGE_RE.search(combined):
        return "challenge_or_error"
    if has_password or (url and LOGIN_PATH_RE.search(url)):
        return "login_wall"
    if len(text.strip()) < 60:
        return "too_short"
    if kind == "pricing":
        has_pricing = bool(PRICING_SIGNAL_RE.search(text))
        evidence_hits = len(PRICE_EVIDENCE_RE.findall(text))
        if evidence_hits < 2:
            if LOGIN_WALL_RE.search(text[:600]):
                return "login_wall"
            return "no_pricing_content"
        if not has_pricing:
            return "no_pricing_content"
    return None


def _dismiss_modals(page: Any) -> None:
    for _ in range(3):
        c = page.evaluate(DISMISS_MODAL_JS)
        if not c:
            break
        page.wait_for_timeout(450)
    try:
        page.keyboard.press("Escape")
        page.wait_for_timeout(250)
    except Exception:
        pass


def _png_to_webp(png_bytes: bytes, dest: Path, quality: int = 80) -> tuple[int, int, int] | None:
    """Convert PNG bytes to WebP; returns (width, height, byte_size) or None if image looks blank."""
    from PIL import Image, ImageStat

    img = Image.open(io.BytesIO(png_bytes)).convert("RGB")
    stat = ImageStat.Stat(img)
    if max(stat.stddev) < 4.0:
        return None
    dest.parent.mkdir(parents=True, exist_ok=True)
    img.save(dest, format="WEBP", quality=quality, method=4)
    return img.width, img.height, dest.stat().st_size


def _launch_browser(p: Any, *, platform: str | None = None) -> Any:
    """Launch headless Edge on Windows (falling back to bundled Chromium) and bundled Chromium on Linux/macOS."""
    plat = platform if platform is not None else sys.platform
    if plat == "win32":
        try:
            return p.chromium.launch(channel="msedge", headless=True)
        except Exception:  # noqa: BLE001
            pass
    return p.chromium.launch(headless=True)


def capture_station(domain: str, *, timeout_ms: int = 28000, quality: int = 80) -> dict[str, Any]:
    """Capture public pricing screenshot + live sanitized announcements/notice for a single domain."""
    from playwright.sync_api import sync_playwright

    now_iso = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    result: dict[str, Any] = {
        "domain": domain,
        "captured_at": now_iso,
        "shots": [],
        "announcements": [],
        "notice_excerpt": "",
        "skipped_reasons": [],
    }

    # 1. Fetch public /api/status + /api/notice for sanitized announcements & pricing note
    st_raw = _fetch_json(f"https://{domain}/api/status", timeout=10.0)
    st_data = (st_raw.get("data") if isinstance(st_raw.get("data"), dict) else st_raw) if isinstance(st_raw, dict) else None
    if st_data:
        result["announcements"] = extract_announcements(st_data, limit=3)
    nt_raw = _fetch_json(f"https://{domain}/api/notice", timeout=8.0)
    if isinstance(nt_raw, dict) and isinstance(nt_raw.get("data"), str):
        nt_txt = sanitize_text(nt_raw["data"], 240)
        if len(nt_txt) >= 12:
            result["notice_excerpt"] = nt_txt

    # 2. Capture public pricing page via headless Edge (never bypasses CAPTCHA/Turnstile)
    candidate_urls = [
        f"https://{domain}/pricing",
        f"https://{domain}/models",
        f"https://{domain}/models.html",
        f"https://{domain}/model",
        f"https://{domain}/",
    ]
    with sync_playwright() as p:
        browser = _launch_browser(p)
        try:
            ctx = browser.new_context(
                viewport=VIEWPORT,
                color_scheme="light",
                locale="zh-CN",
                user_agent=DEFAULT_UA,
                ignore_https_errors=False,
            )
            page = ctx.new_page()
            for url in candidate_urls:
                try:
                    resp = page.goto(url, wait_until="domcontentloaded", timeout=timeout_ms)
                    if resp is None or resp.status >= 400:
                        result["skipped_reasons"].append(f"{url}:http_{resp.status if resp else 'none'}")
                        continue
                    try:
                        page.wait_for_load_state("networkidle", timeout=9000)
                    except Exception:
                        pass
                    page.wait_for_timeout(1400)
                    _dismiss_modals(page)

                    title = page.title() or ""
                    body_text = page.evaluate("() => (document.body && document.body.innerText) ? document.body.innerText : ''") or ""
                    has_pw = bool(page.evaluate(HAS_PASSWORD_JS))
                    final_now = page.url or url
                    is_root_page = final_now.rstrip("/") == f"https://{domain}"
                    check_text = body_text[:2500] if is_root_page else body_text
                    bad = _is_challenge_or_blank(title, check_text, "pricing", url=final_now, has_password=has_pw)

                    # If landed on homepage or login shell with a visible "模型广场"/"Pricing" link, follow it once
                    if is_root_page or bad in ("no_pricing_content", "login_wall"):
                        clicked_label = page.evaluate(CLICK_PRICING_NAV_JS)
                        if clicked_label:
                            try:
                                page.wait_for_load_state("networkidle", timeout=8000)
                            except Exception:
                                pass
                            page.wait_for_timeout(1600)
                            _dismiss_modals(page)
                            title = page.title() or ""
                            body_text = page.evaluate("() => (document.body && document.body.innerText) ? document.body.innerText : ''") or ""
                            has_pw = bool(page.evaluate(HAS_PASSWORD_JS))
                            final_now = page.url or url
                            is_root_page = final_now.rstrip("/") == f"https://{domain}"
                            check_text = body_text[:2500] if is_root_page else body_text
                            bad = _is_challenge_or_blank(title, check_text, "pricing", url=final_now, has_password=has_pw)

                    if bad:
                        result["skipped_reasons"].append(f"{url}:{bad}")
                        continue

                    # Apply strict privacy redaction before snapshotting
                    page.evaluate(REDACT_DOM_JS, False)
                    page.wait_for_timeout(200)
                    png = page.screenshot(type="png", animations="disabled")
                    rel_file = f"{domain}/pricing.webp"
                    saved = _png_to_webp(png, SHOTS_DIR / rel_file, quality=quality)
                    if saved is None:
                        result["skipped_reasons"].append(f"{url}:blank_image")
                        continue
                    w, h, nbytes = saved
                    final_url = page.url or url
                    result["shots"].append({
                        "kind": "pricing",
                        "label": "模型广场实拍",
                        "file": rel_file,
                        "width": w,
                        "height": h,
                        "bytes": nbytes,
                        "auth_mode": "public",
                        "source_url": final_url,
                        "captured_at": now_iso,
                        "note": "公开定价 / 模型广场页面实拍（免登录预览）",
                    })
                    break
                except Exception as exc:
                    result["skipped_reasons"].append(f"{url}:{type(exc).__name__}")
            ctx.close()
        finally:
            browser.close()
    return result


def load_manifest(path: Path = MANIFEST_PATH) -> dict[str, Any]:
    if path.exists():
        try:
            obj = json.loads(path.read_text("utf-8"))
            if isinstance(obj, dict) and isinstance(obj.get("stations"), dict):
                return obj
        except Exception:
            pass
    return {"schema_version": 1, "updated_at": "", "stations": {}}


def save_manifest(manifest: dict[str, Any], path: Path = MANIFEST_PATH) -> None:
    manifest["schema_version"] = 1
    manifest["updated_at"] = datetime.now(timezone.utc).replace(microsecond=0).isoformat()
    path.parent.mkdir(parents=True, exist_ok=True)
    path.write_text(json.dumps(manifest, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")


def load_watchlist_domains(path: Path) -> list[str]:
    """Read `resnap_domains` from `data/ops/watchlist.json` (gracefully returns [] if missing/invalid)."""
    if not path.is_file():
        return []
    try:
        doc = json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return []
    raw = doc.get("resnap_domains") if isinstance(doc, dict) else None
    if not isinstance(raw, list):
        return []
    out: list[str] = []
    seen: set[str] = set()
    for d in raw:
        s = str(d or "").strip().lower()
        if s and "." in s and "/" not in s and s not in seen:
            seen.add(s)
            out.append(s)
    return out


def select_top_domains(
    top_n: int,
    *,
    state_path: Path = DATA / "stations-state.json",
    station_index_path: Path = ROOT / "dist" / "station-index.json",
    pilot_domains: Sequence[str] = PILOT_DOMAINS,
) -> list[str]:
    """Pick Top-N live Stage-1 domains: curated pilots first, then highest-scored / healthiest stations."""
    if top_n <= 0:
        return []
    state: dict[str, Any] = {}
    if state_path.is_file():
        try:
            obj = json.loads(state_path.read_text(encoding="utf-8"))
            if isinstance(obj, dict):
                state = obj
        except Exception:  # noqa: BLE001
            pass

    def _is_live(dom: str) -> bool:
        st = state.get(dom)
        if not isinstance(st, dict):
            return not bool(state)
        if int(st.get("consecutive_failures") or 0) >= 3:
            return False
        if not st.get("last_success_at"):
            return False
        http_c = st.get("last_pricing_http")
        if isinstance(http_c, int) and http_c in (401, 403, 404, 500, 502, 503):
            return False
        return True

    picked: list[str] = []
    seen: set[str] = set()

    def _add(dom: str) -> None:
        d = str(dom or "").strip().lower()
        if d and "." in d and d not in seen and len(picked) < top_n:
            seen.add(d)
            picked.append(d)

    # 1. Live curated pilot stations
    for d in pilot_domains:
        if _is_live(d.lower()):
            _add(d)

    # 2. Highest-scored & richest live Stage-1 stations from dist/station-index.json (when available)
    if len(picked) < top_n and station_index_path.is_file():
        try:
            idx_doc = json.loads(station_index_path.read_text(encoding="utf-8"))
            rows = idx_doc.get("rows") if isinstance(idx_doc, dict) else None
            if isinstance(rows, list):
                ranked = sorted(
                    (r for r in rows if isinstance(r, dict) and r.get("d")),
                    key=lambda r: (-float(r.get("sc") or 0.0), -int(r.get("mc") or 0), str(r.get("d") or "")),
                )
                for r in ranked:
                    d = str(r["d"]).strip().lower()
                    if _is_live(d):
                        _add(d)
                    if len(picked) >= top_n:
                        break
        except Exception:  # noqa: BLE001
            pass

    # 3. Fallback / fill from stations-state.json live HTTP 200 Stage-1 stations
    if len(picked) < top_n and state:
        cands: list[tuple[tuple[int, int, int], str, str]] = []
        for dom, st in state.items():
            if dom.lower() in seen or not _is_live(dom):
                continue
            fails = int(st.get("consecutive_failures") or 0)
            p_ok = 0 if st.get("last_pricing_http") == 200 else 1
            s_ok = 0 if st.get("last_status_http") == 200 else 1
            ts = str(st.get("last_success_at") or "")
            cands.append(((fails, p_ok, s_ok), ts, dom.lower()))
        cands.sort(key=lambda x: x[2])
        cands.sort(key=lambda x: x[1], reverse=True)
        cands.sort(key=lambda x: x[0])
        for _, _, d in cands:
            _add(d)
            if len(picked) >= top_n:
                break

    return picked


_R2_BUCKET_RE = re.compile(r"^[a-z0-9][a-z0-9-]{1,62}$")
_SAFE_REL_WEBP_RE = re.compile(r"^[A-Za-z0-9._-]+/[A-Za-z0-9._-]+\.webp$")


def upload_shots_to_r2(
    rel_files: Sequence[str],
    bucket: str,
    *,
    shots_dir: Path = SHOTS_DIR,
    runner: Any = subprocess.run,
) -> tuple[int, list[str]]:
    """Upload captured `.webp` files to a Cloudflare R2 bucket via wrangler."""
    b = str(bucket or "").strip()
    if not _R2_BUCKET_RE.match(b):
        return 0, [f"invalid_bucket:{b}"]
    uploaded = 0
    failed: list[str] = []
    seen: set[str] = set()
    root_res = shots_dir.resolve()
    for rel in rel_files:
        norm = str(rel or "").strip().replace("\\", "/")
        if not norm or ".." in norm or norm.startswith("/") or norm in seen or not _SAFE_REL_WEBP_RE.match(norm):
            continue
        seen.add(norm)
        src = (shots_dir / norm).resolve()
        if not src.is_relative_to(root_res) or not src.is_file():
            failed.append(f"{norm}:missing")
            continue
        cmd = [
            "npx", "--yes", "wrangler", "r2", "object", "put",
            f"{b}/{norm}", "--file", str(src), "--content-type", "image/webp", "--remote",
        ]
        try:
            r = runner(cmd, capture_output=True, text=True, timeout=60)
            if getattr(r, "returncode", 1) == 0:
                uploaded += 1
            else:
                failed.append(f"{norm}:rc={getattr(r, 'returncode', 1)}")
        except Exception as exc:  # noqa: BLE001
            failed.append(f"{norm}:{type(exc).__name__}")
    return uploaded, failed


def enforce_max_local_shots(
    manifest: dict[str, Any],
    max_local: int,
    *,
    priority_domains: Sequence[str] = (),
    shots_dir: Path = SHOTS_DIR,
) -> int:
    """Cap local `.webp` files kept in `data/shots/` when not uploading to R2; prunes excess files + manifest shots."""
    if max_local <= 0:
        return 0
    sts = manifest.get("stations")
    if not isinstance(sts, dict):
        return 0
    with_shots = [d for d, ent in sts.items() if isinstance(ent, dict) and ent.get("shots")]
    if len(with_shots) <= max_local:
        return 0
    prio_rank: dict[str, int] = {}
    for i, d in enumerate(list(priority_domains) + list(PILOT_DOMAINS)):
        dl = str(d).strip().lower()
        if dl and dl not in prio_rank:
            prio_rank[dl] = i
    with_shots.sort(key=lambda d: (prio_rank.get(d.lower(), 10_000), d))
    # For non-priority ties, keep newest captured_at first
    non_prio = [d for d in with_shots if d.lower() not in prio_rank]
    non_prio.sort(key=lambda d: str((sts.get(d) or {}).get("captured_at") or ""), reverse=True)
    ordered = [d for d in with_shots if d.lower() in prio_rank] + non_prio
    pruned = 0
    for dom in ordered[max_local:]:
        ent = sts.get(dom)
        if not isinstance(ent, dict):
            continue
        for sh in list(ent.get("shots") or []):
            rel = str((sh or {}).get("file") or "").replace("\\", "/")
            if rel and ".." not in rel and not rel.startswith("/") and _SAFE_REL_WEBP_RE.match(rel):
                f = (shots_dir / rel).resolve()
                if f.is_relative_to(shots_dir.resolve()) and f.is_file():
                    try:
                        f.unlink()
                        if f.parent.is_dir() and not any(f.parent.iterdir()):
                            f.parent.rmdir()
                    except OSError:
                        pass
        ent["shots"] = []
        if not (ent.get("announcements") or ent.get("notice_excerpt")):
            sts.pop(dom, None)
        pruned += 1
    return pruned


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Capture redacted WebP station screenshots into data/shots/")
    ap.add_argument("--domains", nargs="*", help="Explicit domains to capture")
    ap.add_argument("--pilot", action="store_true", help="Capture the curated 30-station pilot set")
    ap.add_argument("--top", type=int, default=0, help="Auto-select Top N live Stage-1 stations (pilots + highest scored)")
    ap.add_argument("--from-watchlist", default="", help="Path to data/ops/watchlist.json to merge resnap_domains at front")
    ap.add_argument("--upload-r2-bucket", default="", help="Optional Cloudflare R2 bucket name to upload captured WebP files")
    ap.add_argument("--max-local-shots", type=int, default=0, help="Cap local WebP shot stations kept on disk when not uploading to R2")
    ap.add_argument("--workers", type=int, default=4, help="Parallel browser workers (default 4)")
    ap.add_argument("--timeout", type=int, default=26000, help="Navigation timeout ms (default 26000)")
    ap.add_argument("--quality", type=int, default=80, help="WebP quality (default 80)")
    args = ap.parse_args(argv)

    domains: list[str] = []

    def _extend_unique(items: Sequence[str]) -> None:
        for raw in items:
            d = str(raw or "").strip().lower()
            if d and d not in domains:
                domains.append(d)

    watchlist_doms = load_watchlist_domains(Path(args.from_watchlist)) if args.from_watchlist else []
    if watchlist_doms:
        _extend_unique(watchlist_doms)
    if args.domains:
        _extend_unique(args.domains)
    if args.top and args.top > 0:
        _extend_unique(select_top_domains(args.top))
    if args.pilot or not domains:
        _extend_unique(PILOT_DOMAINS)

    manifest = load_manifest()
    ok_shots = 0
    ok_meta = 0
    failed: list[str] = []
    captured_files: list[str] = []

    print(f"Capturing {len(domains)} stations with {args.workers} workers...", flush=True)
    with concurrent.futures.ThreadPoolExecutor(max_workers=max(1, args.workers)) as pool:
        futs = {pool.submit(capture_station, dom, timeout_ms=args.timeout, quality=args.quality): dom for dom in domains}
        for fut in concurrent.futures.as_completed(futs):
            dom = futs[fut]
            try:
                res = fut.result()
            except Exception as exc:
                failed.append(f"{dom}:{exc}")
                print(f"  [ERR] {dom}: {exc}", flush=True)
                continue
            has_shot = bool(res["shots"])
            has_meta = bool(res["announcements"] or res["notice_excerpt"])
            if not has_shot:
                stale = SHOTS_DIR / dom / "pricing.webp"
                if stale.exists():
                    try:
                        stale.unlink()
                        if stale.parent.exists() and not any(stale.parent.iterdir()):
                            stale.parent.rmdir()
                    except Exception:
                        pass
            if has_shot or has_meta:
                entry = {
                    "captured_at": res["captured_at"],
                    "shots": res["shots"],
                    "announcements": res["announcements"],
                    "notice_excerpt": res["notice_excerpt"],
                }
                manifest["stations"][dom] = entry
                if has_shot:
                    ok_shots += 1
                    captured_files.extend(str(sh["file"]) for sh in res["shots"] if sh.get("file"))
                    kb = res["shots"][0]["bytes"] / 1024
                    print(f"  [OK]  {dom}: shot={kb:.1f}KB, ann={len(res['announcements'])}, notice={len(res['notice_excerpt'])}ch", flush=True)
                else:
                    ok_meta += 1
                    print(f"  [META] {dom}: no shot ({'; '.join(res['skipped_reasons'][:2])}), ann={len(res['announcements'])}, notice={len(res['notice_excerpt'])}ch", flush=True)
            else:
                manifest["stations"].pop(dom, None)
                failed.append(f"{dom}:{'|'.join(res['skipped_reasons'][:2])}")
                print(f"  [SKIP] {dom}: {'; '.join(res['skipped_reasons'][:2])}", flush=True)

    if args.upload_r2_bucket:
        up_ok, up_err = upload_shots_to_r2(captured_files, args.upload_r2_bucket)
        print(f"R2 upload ({args.upload_r2_bucket}): {up_ok} uploaded, {len(up_err)} failed", flush=True)
    elif args.max_local_shots and args.max_local_shots > 0:
        pruned = enforce_max_local_shots(manifest, args.max_local_shots, priority_domains=watchlist_doms)
        if pruned:
            print(f"Capped local shots at {args.max_local_shots}: pruned {pruned} excess station shot(s)", flush=True)

    save_manifest(manifest)
    print(f"\nDone: {ok_shots} stations with WebP shots, {ok_meta} metadata-only, {len(failed)} skipped/failed. Manifest: {MANIFEST_PATH}")
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
