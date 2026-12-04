"""7-gate Data Truthfulness & Completeness Auditor for API Price Radar (`agentied.work`).

Verifies every deployed truth invariant without touching secrets or network:
1. Official pricing provenance & coverage (100% 1P only, zero media token prices, zero missing flagships, promo dates)
2. FX rate plausibility & official registry freshness
3. Station display name hygiene (zero generic engine names like Sub2API / New API)
4. Domain age & shared-host sanity (zero impossible ages, zero shared-host age leaks)
5. Verification ledger anti-spoof gate (zero fake/downgraded/suspect stations in recommendations)
6. Raw quote & flagship recommendation sanity (when data/raw/*.json.gz is present and not --skip-raw)
7. Local secret hygiene (never tracked in git; zero expiring JWTs in auth-targets.local.json)

Usage:
  py -3.12 tools/audit_data.py --strict
  py -3.12 tools/audit_data.py --strict --skip-raw --out-dir data/ops
"""
from __future__ import annotations

import argparse
import gzip
import json
import re
import subprocess
import sys
from collections import Counter, defaultdict
from datetime import date, datetime, timezone
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import build as B  # noqa: E402
import calc_page as CP  # noqa: E402
import en_page as EP  # noqa: E402
import model_specs as MS  # noqa: E402
import pricing as P  # noqa: E402
import psl  # noqa: E402
import timeseries as TS  # noqa: E402

GENERIC_NAMES = frozenset({
    "sub2api", "new api", "one api", "veloera", "voapi",
    "done hub", "one hub", "api", "new-api", "one-api",
})


def _read_json(path: Path, default: Any) -> Any:
    if not path.exists():
        return default
    try:
        return json.loads(path.read_text(encoding="utf-8"))
    except Exception:  # noqa: BLE001
        return default


def _parse_iso_date(val: Any) -> date | None:
    if not val:
        return None
    try:
        return date.fromisoformat(str(val).strip()[:10])
    except ValueError:
        return None


def audit_gate1_official_pricing(root: Path, cfg: dict[str, Any], as_of: date) -> dict[str, Any]:
    """Gate 1: Strict 1P official pricing provenance, zero media token leaks, flagship coverage & promos."""
    data_dir = root / "data"
    dist_dir = root / "dist"
    specs = MS.load_model_specs(data_dir)
    official_doc = _read_json(data_dir / "official-prices.json", {})
    off_models = official_doc.get("models") if isinstance(official_doc.get("models"), dict) else {}
    rate = float(cfg.get("usd_cny_rate") or 6.67)

    non_1p: list[tuple[str, str | None, str | None]] = []
    media_priced: list[str] = []
    for m, sp in specs.items():
        if not isinstance(sp, dict):
            continue
        has_price = bool(
            sp.get("price_verified")
            or sp.get("in_usd") is not None
            or sp.get("out_usd") is not None
            or sp.get("in_cny") is not None
            or sp.get("out_cny") is not None
        )
        if not has_price:
            continue
        if MS._MEDIA_MODEL_RE.search(m):
            media_priced.append(m)
        elif sp.get("source") != "official-registry" and not MS.is_official_price_provider(m, sp.get("provider")):
            non_1p.append((m, sp.get("provider"), sp.get("source")))

    required = list(dict.fromkeys(
        list(TS.TRACKED) + list(B.FLAGSHIP_MODELS) + [x[0] for x in CP.CALC_MODELS] + list(EP.EN_FLAGSHIPS)
    ))
    missing_flagships: list[str] = []
    for m in required:
        sp = specs.get(m)
        in_c, _, _ = MS.official_cny(sp, rate)
        if not sp or in_c is None or in_c <= 0:
            missing_flagships.append(m)

    si = _read_json(dist_dir / "search-index.json", [])
    top100_missing: list[tuple[int, str]] = []
    top100_cn_via_usd: list[tuple[int, str, str]] = []
    cn_1p = {"alibaba-cn", "alibaba", "zhipuai", "zhipu", "moonshotai-cn", "moonshotai", "minimax-cn", "minimax", "volcengine", "deepseek", "xiaomi"}
    if isinstance(si, list):
        si_sorted = sorted((x for x in si if isinstance(x, dict) and x.get("m")), key=lambda x: -int(x.get("n") or 0))
        for x in si_sorted[:100]:
            m = str(x["m"])
            n = int(x.get("n") or 0)
            if MS._MEDIA_MODEL_RE.search(m):
                continue
            sp = specs.get(m) or {}
            in_c, _, _ = MS.official_cny(sp, rate)
            if in_c is None:
                top100_missing.append((n, m))
            elif str(sp.get("currency") or "").upper() != "CNY" and str(sp.get("provider") or "") in cn_1p:
                top100_cn_via_usd.append((n, m, str(sp.get("provider") or "")))

    promo_alerts: list[dict[str, Any]] = []
    seen_promo: set[str] = set()
    for src in (off_models, specs):
        for m, sp in src.items():
            if not isinstance(sp, dict) or m in seen_promo:
                continue
            pd = _parse_iso_date(sp.get("promo_until"))
            if pd is None:
                continue
            seen_promo.add(m)
            days_left = (pd - as_of).days
            if days_left <= 3:
                promo_alerts.append({
                    "model": m,
                    "promo_until": pd.isoformat(),
                    "days_left": days_left,
                    "status": "expired" if days_left < 0 else "expiring_soon",
                    "post_promo_in_usd": sp.get("post_promo_in_usd"),
                    "post_promo_out_usd": sp.get("post_promo_out_usd"),
                })

    hard_fails: list[str] = []
    warnings: list[str] = []
    if non_1p:
        hard_fails.append(f"非一手供应商提供官方价 {len(non_1p)} 项: {non_1p[:5]}")
    if media_priced:
        hard_fails.append(f"媒体按次模型混入 token 官方价 {len(media_priced)} 项: {media_priced[:5]}")
    if missing_flagships:
        hard_fails.append(f"旗舰/核心跟踪模型缺失官方价 {len(missing_flagships)} 项: {missing_flagships}")
    if top100_missing:
        warnings.append(f"前 100 热门非媒体模型尚有 {len(top100_missing)} 个未收录官网原价: {[x[1] for x in top100_missing[:8]]}")
    if top100_cn_via_usd:
        warnings.append(f"前 100 热门国产模型尚有 {len(top100_cn_via_usd)} 个经 USD 折算而非直连人民币: {[x[1] for x in top100_cn_via_usd[:8]]}")
    for pa in promo_alerts:
        tag = "已过期" if pa["days_left"] < 0 else (f"今日到期" if pa["days_left"] == 0 else f"{pa['days_left']} 天内到期")
        warnings.append(f"推广期官方价提醒: {pa['model']} 推广期至 {pa['promo_until']}（{tag}）")

    return {
        "gate": "1_official_pricing",
        "title": "官方原价一手溯源与覆盖",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {
            "total_specs": len(specs),
            "verified_1p_priced": sum(1 for sp in specs.values() if isinstance(sp, dict) and sp.get("price_verified")),
            "native_cny_priced": sum(1 for sp in specs.values() if isinstance(sp, dict) and isinstance(sp.get("in_cny"), (int, float))),
            "non_1p_count": len(non_1p),
            "media_priced_count": len(media_priced),
            "missing_flagships": missing_flagships,
            "top100_missing_non_media": top100_missing,
            "top100_cn_via_usd": top100_cn_via_usd,
            "promo_alerts": promo_alerts,
        },
    }


def audit_gate2_fx_and_freshness(root: Path, cfg: dict[str, Any], as_of: date) -> dict[str, Any]:
    """Gate 2: Verify USD/CNY rate plausibility and curated official-prices.json freshness."""
    data_dir = root / "data"
    rate = cfg.get("usd_cny_rate")
    off_doc = _read_json(data_dir / "official-prices.json", {})
    upd = _parse_iso_date(off_doc.get("updated_at"))
    hard_fails: list[str] = []
    warnings: list[str] = []
    if not isinstance(rate, (int, float)) or isinstance(rate, bool) or not (5.5 <= float(rate) <= 8.0):
        hard_fails.append(f"usd_cny_rate={rate} 超出合理区间 [5.5, 8.0]")
    age_days = (as_of - upd).days if upd else None
    if upd is None:
        warnings.append("official-prices.json 缺少 valid updated_at 日期")
    elif age_days is not None and age_days > 30:
        warnings.append(f"official-prices.json 已 {age_days} 天未人工复核（updated_at={upd.isoformat()}）")
    return {
        "gate": "2_fx_and_freshness",
        "title": "汇率参数与一手价格库鲜活度",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {
            "usd_cny_rate": rate,
            "official_prices_updated_at": upd.isoformat() if upd else None,
            "official_prices_age_days": age_days,
        },
    }


def audit_gate3_display_names(root: Path) -> dict[str, Any]:
    """Gate 3: Verify zero generic engine names leak into dist/station-index.json."""
    st_idx = _read_json(root / "dist" / "station-index.json", {})
    rows = st_idx.get("rows") if isinstance(st_idx, dict) else None
    hard_fails: list[str] = []
    warnings: list[str] = []
    hits: list[tuple[str, str]] = []
    if not isinstance(rows, list):
        hard_fails.append("缺少 dist/station-index.json rows 列表")
        rows = []
    for r in rows:
        if not isinstance(r, dict):
            continue
        nm = str(r.get("n") or "").strip()
        if nm and nm.lower() in GENERIC_NAMES:
            hits.append((str(r.get("d") or ""), nm))
    if hits:
        hard_fails.append(f"站点索引存在 {len(hits)} 个泛化系统默认名称: {hits[:8]}")
    return {
        "gate": "3_display_names",
        "title": "站点名称去泛化清洗",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {"stations_checked": len(rows), "generic_name_hits": hits[:20]},
    }


def audit_gate4_domain_age_and_hosts(root: Path) -> dict[str, Any]:
    """Gate 4: Zero impossible domain ages or shared-host age leaks; warn on suspect multi-subdomain hosts."""
    st_idx = _read_json(root / "dist" / "station-index.json", {})
    rows = st_idx.get("rows") if isinstance(st_idx, dict) and isinstance(st_idx.get("rows"), list) else []
    intel = _read_json(root / "data" / "intel.json", {})
    if not isinstance(intel, dict):
        intel = {}

    bad_ages: list[tuple[str, Any]] = []
    shared_leaks: list[tuple[str, Any, Any]] = []
    known_age = 0
    for r in rows:
        if not isinstance(r, dict):
            continue
        dom = str(r.get("d") or "")
        age = r.get("age")
        if isinstance(age, (int, float)) and not isinstance(age, bool):
            known_age += 1
            if age < 0 or age > 12000:
                bad_ages.append((dom, age))
            it = intel.get(dom) or {}
            if r.get("sh") or it.get("shared_host") or psl.shared_host_of(dom):
                shared_leaks.append((dom, r.get("sh") or it.get("shared_host") or psl.shared_host_of(dom), age))

    suf_cnt: Counter[str] = Counter()
    for dom, it in intel.items():
        if not isinstance(it, dict) or it.get("shared_host"):
            continue
        age_d = it.get("domain_age_days")
        parts = dom.split(".")
        if isinstance(age_d, (int, float)) and age_d > 1500 and len(parts) >= 3:
            suf = ".".join(parts[-2:])
            if suf not in psl.MULTI_LEVEL_TLDS and suf not in psl.SHARED_HOST_SUFFIXES:
                suf_cnt[suf] += 1
    suspect_roots = [(s, c) for s, c in suf_cnt.most_common(10) if c >= 3]

    hard_fails: list[str] = []
    warnings: list[str] = []
    if bad_ages:
        hard_fails.append(f"异常域名年龄 (<0 或 >12000 天): {bad_ages[:8]}")
    if shared_leaks:
        hard_fails.append(f"共享托管子域名泄漏宿主域名年龄: {shared_leaks[:8]}")
    if suspect_roots:
        warnings.append(f"发现 ≥3 个子域共享 >1500 天老域名（请核对是否为公共免费域名）: {suspect_roots}")

    return {
        "gate": "4_domain_age_hygiene",
        "title": "建站年限与托管域名隔离",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {
            "stations_with_age": known_age,
            "stations_total": len(rows),
            "bad_ages": bad_ages[:20],
            "shared_host_leaks": shared_leaks[:20],
            "suspect_multi_subdomain_roots": suspect_roots,
        },
    }


def audit_gate5_verification_anti_spoof(root: Path) -> dict[str, Any]:
    """Gate 5: Ensure fake/downgraded/suspect stations never appear in homepage wizard, flagship recs, or deals feed."""
    verif = _read_json(root / "data" / "verifications" / "latest.json", {})
    v_st = verif.get("stations") if isinstance(verif, dict) and isinstance(verif.get("stations"), dict) else {}
    bad_ver = {d for d, v in v_st.items() if isinstance(v, dict) and v.get("verdict") in ("fake", "downgraded", "suspect")}
    hard_bad_ver = {d for d, v in v_st.items() if isinstance(v, dict) and v.get("verdict") in ("fake", "downgraded")}

    home_path = root / "dist" / "index.html"
    hard_fails: list[str] = []
    warnings: list[str] = []
    wiz_leaks: list[str] = []
    fx_leaks: list[str] = []
    deals_leaks: list[str] = []
    sponsor_leaks: list[str] = []

    if not home_path.exists():
        hard_fails.append("缺少 dist/index.html")
    else:
        home_html = home_path.read_text(encoding="utf-8")
        m_wiz = re.search(r'<script type="application/json" id="wiz-data">(.*?)</script>', home_html, re.S)
        if m_wiz:
            try:
                wdoc = json.loads(m_wiz.group(1))
            except ValueError:
                wdoc = {}
                hard_fails.append("首页 #wiz-data JSON 解析失败")
            wiz_doms: set[str] = set()
            # Live payload shape is picks -> scene -> goal -> [{"d": domain}]; legacy "results"/"dom" kept for compatibility.
            for key, dkey in (("picks", "d"), ("results", "dom")):
                for sc_picks in (wdoc.get(key) or {}).values():
                    if isinstance(sc_picks, dict):
                        for rows in sc_picks.values():
                            for row in (rows or []):
                                if isinstance(row, dict) and row.get(dkey):
                                    wiz_doms.add(str(row[dkey]))
            wiz_leaks = sorted(bad_ver & wiz_doms)
        m_fx = re.search(r'<table class="plain fx-tbl">.*?</table>', home_html, re.S)
        if m_fx:
            rec_doms = set(re.findall(r'<td class="fx-rec">.*?href="/site/([^/"]+)/"', m_fx.group(0), re.S))
            fx_leaks = sorted(bad_ver & rec_doms)

    deals_path = root / "dist" / "deals-feed.json"
    if deals_path.exists():
        try:
            ddoc = json.loads(deals_path.read_text(encoding="utf-8"))
        except ValueError:
            ddoc = {}
            hard_fails.append("dist/deals-feed.json JSON 解析失败")
        deals_doms = {
            str(it.get("domain") or "").strip().lower()
            for it in (ddoc.get("items") or [])
            if isinstance(it, dict) and it.get("domain")
        }
        sponsor_doms: set[str] = set()
        for sp in (ddoc.get("sponsors") or []):
            if not isinstance(sp, dict):
                continue
            sd = str(sp.get("domain") or "").strip().lower()
            if sd:
                sponsor_doms.add(sd)
            sh = str(sp.get("href") or "").strip()
            if sh.startswith("/site/"):
                seg = sh[len("/site/"):].split("/", 1)[0].strip().lower()
                if seg:
                    sponsor_doms.add(seg)
            elif sh.startswith("https://"):
                from urllib.parse import urlsplit
                host = (urlsplit(sh).hostname or "").strip().lower()
                if host:
                    sponsor_doms.add(host)
        sponsor_leaks = sorted(hard_bad_ver & sponsor_doms)
        deals_leaks = sorted(hard_bad_ver & (deals_doms | sponsor_doms))

    if wiz_leaks:
        hard_fails.append(f"30 秒选站向导混入红牌/可疑/降智站: {wiz_leaks}")
    if fx_leaks:
        hard_fails.append(f"首页旗舰矩阵推荐混入红牌/可疑/降智站: {fx_leaks}")
    if deals_leaks:
        hard_fails.append(f"活动消息流 deals-feed.json 混入红牌/降智站: {deals_leaks}")
    if sponsor_leaks:
        hard_fails.append(f"推广位 sponsors 混入红牌/降智站: {sponsor_leaks}")

    verdicts = dict(Counter(str(v.get("verdict") or "") for v in v_st.values() if isinstance(v, dict)))
    return {
        "gate": "5_verification_anti_spoof",
        "title": "验真红牌站点防推荐泄漏",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {
            "verdict_counts": verdicts,
            "wiz_leaks": wiz_leaks,
            "flagship_matrix_leaks": fx_leaks,
            "deals_feed_leaks": deals_leaks,
            "sponsor_leaks": sponsor_leaks,
        },
    }


def audit_gate6_raw_quotes_and_recs(root: Path, cfg: dict[str, Any], *, skip_raw: bool = False) -> dict[str, Any]:
    """Gate 6: Scan raw snapshots + homepage flagship recommendations for anomalies/outliers."""
    if skip_raw:
        return {
            "gate": "6_quote_and_rec_sanity",
            "title": "报价异常与旗舰推荐抽检（已跳过 --skip-raw）",
            "status": "ok",
            "hard_fails": [],
            "warnings": [],
            "metrics": {"skipped": True},
        }

    raw_dir = root / "data" / "raw"
    raw_files = list(raw_dir.glob("*.json.gz")) if raw_dir.exists() else []
    specs = MS.load_model_specs(root / "data")
    rate = float(cfg.get("usd_cny_rate") or 6.67)
    watch = set(B.FLAGSHIP_MODELS) | {"gemini-3.8-flash", "claude-fable-5-2", "gpt-6.2-astra"}

    warnings: list[str] = []
    if not raw_files:
        return {
            "gate": "6_quote_and_rec_sanity",
            "title": "报价异常与旗舰推荐抽检（无本地快照目录，跳过）",
            "status": "ok",
            "hard_fails": [],
            "warnings": [],
            "metrics": {"raw_files": 0},
        }

    by_model: dict[str, list[P.Quote]] = defaultdict(list)
    for f in raw_files:
        try:
            snap = json.loads(gzip.decompress(f.read_bytes()).decode("utf-8"))
        except Exception:  # noqa: BLE001
            continue
        dom = snap.get("domain") or f.name[:-8]
        qs, _ = P.normalize_station(dom, snap.get("pricing"), snap.get("status"))
        for q in qs:
            by_model[q.canonical].append(q)
    B.mark_anomalies(by_model, cfg)

    out_lt_in: list[tuple[Any, ...]] = []
    high_raw: list[tuple[Any, ...]] = []
    high_unmasked: list[tuple[Any, ...]] = []
    ultra_low_std: list[tuple[Any, ...]] = []

    for m in sorted(watch):
        sp = specs.get(m)
        off_in = MS.official_cny(sp, rate)[0] if sp else None
        for q in by_model.get(m) or []:
            if q.kind != "token" or q.lane != "standard" or q.free or q.welfare:
                continue
            if not q.anomaly and q.input_cny and q.output_cny and q.output_cny < q.input_cny * 0.95:
                out_lt_in.append((q.domain, m, q.group, round(q.input_cny, 4), round(q.output_cny, 4)))
            if off_in and off_in > 0 and q.input_cny:
                ratio = q.input_cny / off_in
                if ratio > 20.0:
                    high_raw.append((q.domain, m, q.group, round(q.input_cny, 2), round(ratio, 1)))
                    if not q.anomaly:
                        high_unmasked.append((q.domain, m, q.group, round(q.input_cny, 2), round(ratio, 1)))
                elif not q.anomaly and ratio < 0.02:
                    ultra_low_std.append((q.domain, m, q.group, round(q.input_cny, 4), round(ratio, 4)))

    # Inspect homepage flagship matrix recommended picks
    rec_warnings: list[tuple[Any, ...]] = []
    home_path = root / "dist" / "index.html"
    if home_path.exists():
        html = home_path.read_text(encoding="utf-8")
        m_fx = re.search(r'<table class="plain fx-tbl">.*?</table>', html, re.S)
        if m_fx:
            for tr in re.findall(r"<tr>(.*?)</tr>", m_fx.group(0), re.S):
                mm = re.search(r'<a href="/model/[^"]+/"><code>([^<]+)</code></a>', tr)
                mr = re.search(r'<td class="fx-rec">(.*?)</td>', tr, re.S)
                if not (mm and mr):
                    continue
                canon = mm.group(1)
                rc = mr.group(1)
                dm = re.search(r'href="/site/([^/"]+)/"', rc)
                pm = re.search(r"<small>¥([0-9.]+)", rc)
                is_probed = "实扣核验" in rc
                if dm and pm:
                    rec_px = float(pm.group(1))
                    off_in = MS.official_cny(specs.get(canon), rate)[0]
                    if off_in and off_in > 0 and rec_px < off_in * 0.10 and not is_probed:
                        rec_warnings.append((canon, dm.group(1), rec_px, round(off_in, 2), round(rec_px / off_in * 100, 1)))

    if high_unmasked:
        warnings.append(f"旗舰标准分组仍有 {len(high_unmasked)} 条未屏蔽 >20× 官网高价异常: {high_unmasked[:5]}")
    if rec_warnings:
        warnings.append(f"首页旗舰常规推荐有 {len(rec_warnings)} 项低于官网 1 折且未实扣核验（请人工抽检）: {rec_warnings}")
    if out_lt_in:
        warnings.append(f"旗舰常规报价出现 {len(out_lt_in)} 条输出价低于输入价: {out_lt_in[:5]}")

    return {
        "gate": "6_quote_and_rec_sanity",
        "title": "报价异常与旗舰推荐抽检",
        "status": "warn" if warnings else "ok",
        "hard_fails": [],
        "warnings": warnings,
        "metrics": {
            "raw_files": len(raw_files),
            "flagship_output_lt_input": len(out_lt_in),
            "flagship_high_20x_raw": len(high_raw),
            "flagship_high_20x_unmasked": len(high_unmasked),
            "flagship_ultra_low_lt2pct_std": len(ultra_low_std),
            "flagship_ultra_low_samples": ultra_low_std[:10],
            "homepage_rec_lt10pct_unprobed": rec_warnings,
        },
    }


def audit_gate7_secret_hygiene(root: Path) -> dict[str, Any]:
    """Gate 7: Local credential files must NEVER be git-tracked, and auth-targets must hold 0 expiring JWTs."""
    hard_fails: list[str] = []
    warnings: list[str] = []
    tracked: list[str] = []
    if (root / ".git").exists():
        try:
            cp = subprocess.run(
                ["git", "-C", str(root), "ls-files", "data/auth-targets.local.json", "data/email-observer.local.json", "data/probe-accounts.local.json", "data/probe-keys.local.json"],
                capture_output=True, text=True, check=False,
            )
            tracked = [ln.strip() for ln in cp.stdout.splitlines() if ln.strip()]
        except Exception:  # noqa: BLE001
            pass
    if tracked:
        hard_fails.append(f"敏感凭证文件已被 git 追踪（高危！）: {tracked}")

    auth_p = root / "data" / "auth-targets.local.json"
    n_targets = 0
    expiring_count = 0
    if auth_p.exists():
        doc = _read_json(auth_p, {})
        if isinstance(doc, dict):
            n_targets = len(doc)
            for v in doc.values():
                if not isinstance(v, dict):
                    continue
                tok = str(v.get("access_token") or "")
                has_login = bool((v.get("username") or v.get("email")) and v.get("password"))
                has_refresh = bool(v.get("refresh_token"))
                if (tok.startswith("eyJ") and not (has_login or has_refresh)) or (v.get("cookie") and not tok and not has_login):
                    expiring_count += 1
    if expiring_count:
        warnings.append(f"auth-targets.local.json 中有 {expiring_count} 条易失效 JWT/Cookie 凭证建议转永久化")

    cat_p = root / "data" / "closed-catalog.json"
    n_cat_stations = 0
    if cat_p.exists():
        cat_raw = cat_p.read_text(encoding="utf-8", errors="replace")
        if re.search(r"sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}", cat_raw):
            hard_fails.append("data/closed-catalog.json 检测到疑似 API Key 或 JWT 泄露（高危！）")
        cat_doc = _read_json(cat_p, {})
        cat_st = cat_doc.get("stations") if isinstance(cat_doc, dict) else {}
        if isinstance(cat_st, dict):
            n_cat_stations = len(cat_st)
            forbidden_keys = {"password", "access_token", "refresh_token", "api_key", "cookie", "email"}
            for dom, rec in cat_st.items():
                if isinstance(rec, dict) and (forbidden_keys & set(rec.keys())):
                    hard_fails.append(f"data/closed-catalog.json[{dom}] 含禁止公开字段: {sorted(forbidden_keys & set(rec.keys()))}")

    return {
        "gate": "7_secret_hygiene",
        "title": "本地凭证防泄漏与永久性校验",
        "status": "fail" if hard_fails else ("warn" if warnings else "ok"),
        "hard_fails": hard_fails,
        "warnings": warnings,
        "metrics": {
            "tracked_secret_files": tracked,
            "local_auth_targets_count": n_targets,
            "expiring_jwt_or_cookie_count": expiring_count,
            "closed_catalog_stations": n_cat_stations,
            "verified_merchants_audited": _audit_merchant_registry(root, hard_fails),
        },
    }


def _audit_merchant_registry(root: Path, hard_fails: list[str]) -> int:
    """Enforce zero secrets, mandatory ownership proofs & anti-spoof isolation on merchant ledgers."""
    m_p = root / "data" / "merchants.json"
    n_p = root / "data" / "merchant-notices.json"
    verif_doc = _read_json(root / "data" / "verifications" / "latest.json", {})
    verif_st = verif_doc.get("stations") if isinstance(verif_doc, dict) else {}
    if not isinstance(verif_st, dict):
        verif_st = {}

    secret_rx = re.compile(r"sk-[A-Za-z0-9_-]{16,}|eyJ[A-Za-z0-9_-]{10,}\.[A-Za-z0-9_-]{6,}")
    forbidden_fields = {"password", "api_key", "access_token", "refresh_token", "manage_token", "cookie"}
    merchants: dict[str, Any] = {}
    if m_p.exists():
        raw_txt = m_p.read_text(encoding="utf-8", errors="replace")
        if secret_rx.search(raw_txt):
            hard_fails.append("data/merchants.json 检测到疑似密钥或 JWT 泄露（高危！）")
        m_doc = _read_json(m_p, {})
        m_map = m_doc.get("merchants") if isinstance(m_doc, dict) else {}
        if isinstance(m_map, dict):
            merchants = m_map
            for dom, rec in m_map.items():
                if not isinstance(rec, dict):
                    continue
                if forbidden_fields & set(rec.keys()):
                    hard_fails.append(f"data/merchants.json[{dom}] 含禁止公开字段: {sorted(forbidden_fields & set(rec.keys()))}")
                if rec.get("status") == "verified":
                    proof = rec.get("ownership_proof")
                    if not isinstance(proof, dict) or not proof.get("verified_at") or not proof.get("token_sha256"):
                        hard_fails.append(f"data/merchants.json[{dom}] 已认证商家缺少完整 ownership_proof")
                    vd = str(((verif_st.get(dom) or {}).get("verdict")) or "").lower()
                    if vd in ("fake", "suspect"):
                        hard_fails.append(f"data/merchants.json[{dom}] 已触发 {vd} 红牌，禁止保持 verified 状态")

    if n_p.exists():
        raw_n = n_p.read_text(encoding="utf-8", errors="replace")
        if secret_rx.search(raw_n):
            hard_fails.append("data/merchant-notices.json 检测到疑似密钥或 JWT 泄露（高危！）")
        n_doc = _read_json(n_p, {})
        n_list = n_doc.get("notices") if isinstance(n_doc, dict) else []
        if isinstance(n_list, list):
            for n in n_list:
                if not isinstance(n, dict) or n.get("status") != "approved":
                    continue
                dom = str(n.get("domain") or "").lower()
                m_rec = merchants.get(dom)
                if not isinstance(m_rec, dict) or m_rec.get("status") != "verified":
                    hard_fails.append(f"data/merchant-notices.json 存在未认证或非活跃商家已生效公告: {dom}")
                vd = str(((verif_st.get(dom) or {}).get("verdict")) or "").lower()
                if vd in ("fake", "suspect", "downgraded"):
                    hard_fails.append(f"data/merchant-notices.json 禁止展示 {vd} 站点公告: {dom}")

    return sum(1 for m in merchants.values() if isinstance(m, dict) and m.get("status") == "verified")


def run_audit(root: Path, *, skip_raw: bool = False, as_of: date | None = None) -> dict[str, Any]:
    """Run all 7 truthfulness gates against `root` and return normalized structured summary."""
    today = as_of or datetime.now(timezone.utc).date()
    cfg = _read_json(root / "config.json", {})
    if not isinstance(cfg, dict):
        cfg = {}
    gates = [
        audit_gate1_official_pricing(root, cfg, today),
        audit_gate2_fx_and_freshness(root, cfg, today),
        audit_gate3_display_names(root),
        audit_gate4_domain_age_and_hosts(root),
        audit_gate5_verification_anti_spoof(root),
        audit_gate6_raw_quotes_and_recs(root, cfg, skip_raw=skip_raw),
        audit_gate7_secret_hygiene(root),
    ]
    hard_fails = sum(len(g["hard_fails"]) for g in gates)
    warnings = sum(len(g["warnings"]) for g in gates)
    return {
        "audited_at": datetime.now(timezone.utc).replace(microsecond=0).isoformat(),
        "as_of": today.isoformat(),
        "hard_fail_count": hard_fails,
        "warning_count": warnings,
        "passed": hard_fails == 0,
        "gates": gates,
    }


def render_markdown(report: dict[str, Any]) -> str:
    """Format audit result as a concise Chinese Markdown report."""
    lines = [
        "# API 比价雷达 · 全站数据真实性与完整性审阅报告",
        "",
        f"- 审阅时间：`{report['audited_at']}`（校验基准日 `{report['as_of']}`）",
        f"- 总体结论：**{'通过（0 项硬失败）' if report['passed'] else '未通过'}** · 硬失败 **{report['hard_fail_count']}** · 人工关注警告 **{report['warning_count']}**",
        "",
        "| 闸门 | 检查项 | 状态 | 关键指标 |",
        "| --- | --- | --- | --- |",
    ]
    badge = {"ok": "PASS", "warn": "WARN", "fail": "FAIL"}
    for g in report["gates"]:
        m = g.get("metrics") or {}
        brief = ", ".join(f"{k}={v}" for k, v in list(m.items())[:4] if not isinstance(v, list))
        lines.append(f"| `{g['gate']}` | {g['title']} | **{badge.get(g['status'], g['status'])}** | {brief} |")
    lines.append("")
    for g in report["gates"]:
        if g["hard_fails"] or g["warnings"]:
            lines.append(f"## {g['title']} (`{g['gate']}`)")
            for hf in g["hard_fails"]:
                lines.append(f"- **[HARD FAIL]** {hf}")
            for w in g["warnings"]:
                lines.append(f"- **[WARN]** {w}")
            lines.append("")
    return "\n".join(lines).rstrip() + "\n"


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__)
    ap.add_argument("--root", type=Path, default=ROOT)
    ap.add_argument("--out-dir", type=Path, default=None, help="defaults to <root>/data/ops")
    ap.add_argument("--strict", action="store_true", help="exit 1 if any hard fail exists")
    ap.add_argument("--skip-raw", action="store_true", help="skip scanning data/raw/*.json.gz")
    ap.add_argument("--as-of", type=str, default=None, help="override YYYY-MM-DD date for promo expiry checks")
    args = ap.parse_args()

    as_of_d = _parse_iso_date(args.as_of) if args.as_of else None
    report = run_audit(args.root, skip_raw=args.skip_raw, as_of=as_of_d)
    out_dir = args.out_dir or (args.root / "data" / "ops")
    out_dir.mkdir(parents=True, exist_ok=True)
    (out_dir / "data-audit-report.json").write_text(json.dumps(report, ensure_ascii=False, indent=2), encoding="utf-8")
    md = render_markdown(report)
    (out_dir / "data-audit-report.md").write_text(md, encoding="utf-8")

    summary = {
        "passed": report["passed"],
        "hard_fail_count": report["hard_fail_count"],
        "warning_count": report["warning_count"],
        "gates": [(g["gate"], g["status"], len(g["hard_fails"]), len(g["warnings"])) for g in report["gates"]],
    }
    print(json.dumps(summary, ensure_ascii=False, indent=2))
    if args.strict and not report["passed"]:
        sys.exit(1)


if __name__ == "__main__":
    main()
