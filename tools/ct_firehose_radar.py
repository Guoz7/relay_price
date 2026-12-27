"""Pack C: 24/7 Planetary RFC 6962 Certificate Transparency Firehose Radar (stdlib only, zero API keys).

Directly consumes public planetary CT logs (Cloudflare Nimbus, Google Argon, DigiCert Wyvern, Sectigo Sabre),
extracting newly issued TLS SANs at high throughput with persistent checkpointing, filtering for AI relay
hostname signatures, and verifying live hits via production `adapters.adapt()`.

Modes:
  - Batch (GitHub Actions / cron):  python tools/ct_firehose_radar.py --batch-seconds 240 --workers 12 --merge-seeds
  - Daemon (24/7 VPS systemd):      python tools/ct_firehose_radar.py --daemon --workers 16 --out-file /var/lib/ct-radar/found.jsonl
"""
from __future__ import annotations

import argparse
import base64
import json
import re
import ssl
import struct
import sys
import time
import urllib.error
import urllib.request
from concurrent.futures import ThreadPoolExecutor, as_completed
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))

import discover_100x as D100  # noqa: E402
import refresh as R  # noqa: E402

DEFAULT_CKPT = ROOT / "data" / "ops" / "ct-radar-checkpoint.json"
DEFAULT_REPORT = ROOT / "data" / "ops" / "ct-radar-last.json"

CT_LOGS = (
    ("trustasia_2026b", "https://ct2026-b.trustasia.com/log2026b"),
    ("trustasia_hetu2027", "https://hetu2027.trustasia.com/hetu2027"),
    ("cf_nimbus2027", "https://ct.cloudflare.com/logs/nimbus2027"),
    ("digicert_wyvern2027h1", "https://wyvern.ct.digicert.com/2027h1"),
)

# High-precision AI relay hostname regex (balances recall vs noise across 10M+ certs/day)
RELAY_HOST_RE = re.compile(
    r"(?:new-?api|sub2api|one-?api|one-?hub|done-?hub|veloera|voapi|rix-?api|zhongzhuan|aigc-?api|"
    r"claude[-_.]?(?:api|code|relay|proxy)|codex[-_.]?(?:api|relay|proxy)|gpt[-_.]?(?:api|relay|proxy|hub)|"
    r"deepseek[-_.]?api|gemini[-_.]?api|llm[-_.]?(?:api|relay|router|proxy|hub|gw)|"
    r"token[-_.]?(?:api|hub|relay|router|price)|ai[-_.]?(?:relay|router|gateway|proxy|api)|"
    r"api[-_.]?(?:relay|router|proxy|hub|station|center|pool|key|token)|"
    r"(?:^|\.)(?:api[1-9]|sub2|newapi|relay|aigw|aigc)\.)",
    re.I,
)

_SAN_OID = b"\x55\x1d\x11"
_CTX = ssl._create_unverified_context()


def _der_read_tlv(data: bytes, idx: int) -> tuple[int | None, bytes, int]:
    if idx >= len(data):
        return None, b"", idx
    tag = data[idx]
    idx += 1
    if idx >= len(data):
        return None, b"", idx
    length = data[idx]
    idx += 1
    if length & 0x80:
        num = length & 0x7F
        if idx + num > len(data):
            return None, b"", len(data)
        length = int.from_bytes(data[idx : idx + num], "big")
        idx += num
    return tag, data[idx : idx + length], idx + length


def _der_iter(data: bytes) -> list[tuple[int, bytes]]:
    out: list[tuple[int, bytes]] = []
    idx = 0
    while idx < len(data):
        tag, val, nxt = _der_read_tlv(data, idx)
        if tag is None or nxt <= idx:
            break
        out.append((tag, val))
        idx = nxt
    return out


def parse_san_from_der(der: bytes) -> list[str]:
    sans: list[str] = []
    try:
        top = _der_iter(der)
        if not top or top[0][0] != 0x30:
            return sans
        cert_seq = _der_iter(top[0][1])
        if not cert_seq or cert_seq[0][0] != 0x30:
            return sans
        for tag, val in _der_iter(cert_seq[0][1]):
            if tag != 0xA3:
                continue
            ext_wrap = _der_iter(val)
            if not ext_wrap or ext_wrap[0][0] != 0x30:
                continue
            for etag, eval_ in _der_iter(ext_wrap[0][1]):
                if etag != 0x30:
                    continue
                parts = _der_iter(eval_)
                if len(parts) < 2 or _SAN_OID not in parts[0][1]:
                    continue
                ext_val = next((pv for pt, pv in parts if pt == 0x04), None)
                if not ext_val:
                    continue
                gn = _der_iter(ext_val)
                if not gn or gn[0][0] != 0x30:
                    continue
                for gtag, gval in _der_iter(gn[0][1]):
                    if gtag == 0x82:
                        sans.append(gval.decode("ascii", "replace"))
    except Exception:  # noqa: BLE001
        pass
    return sans


def parse_ct_entry_sans(entry: dict[str, Any]) -> list[str]:
    try:
        leaf = base64.b64decode(entry["leaf_input"])
        if len(leaf) < 15:
            return []
        entry_type = struct.unpack(">H", leaf[10:12])[0]
        if entry_type == 0:
            clen = int.from_bytes(leaf[12:15], "big")
            return parse_san_from_der(leaf[15 : 15 + clen])
        if entry_type == 1:
            extra = base64.b64decode(entry["extra_data"])
            clen = int.from_bytes(extra[0:3], "big")
            return parse_san_from_der(extra[3 : 3 + clen])
    except Exception:  # noqa: BLE001
        pass
    return []


def _fetch_json(url: str, timeout: float = 10.0) -> tuple[int, dict[str, Any] | None]:
    req = urllib.request.Request(url, headers={"User-Agent": "RelayPriceCTRadar/1.0"})
    try:
        with urllib.request.urlopen(req, timeout=timeout, context=_CTX) as resp:
            return int(resp.status), json.loads(resp.read(4_000_000).decode("utf-8", "replace"))
    except urllib.error.HTTPError as e:
        return int(e.code), None
    except Exception:  # noqa: BLE001
        return 0, None


def scan_log_window(
    name: str,
    base_url: str,
    start_idx: int | None,
    *,
    max_entries: int = 8000,
    lookback: int = 4000,
    deadline_ts: float = 0.0,
) -> tuple[int, int, set[str]]:
    _, sth = _fetch_json(f"{base_url}/ct/v1/get-sth", timeout=8.0)
    if not sth or "tree_size" not in sth:
        return start_idx or 0, 0, set()
    tree_size = int(sth["tree_size"])
    cur = start_idx if (start_idx is not None and 0 < start_idx <= tree_size) else max(0, tree_size - lookback)
    end_limit = min(tree_size - 1, cur + max_entries - 1)
    is_trustasia = "trustasia" in base_url
    batch_sz = 64 if is_trustasia else 256
    pace_s = 0.35 if is_trustasia else 0.0
    scanned = 0
    retries_429 = 0
    hits: set[str] = set()
    while cur <= end_limit:
        if deadline_ts and time.time() >= deadline_ts:
            break
        batch_end = min(cur + batch_sz - 1, end_limit)
        status, doc = _fetch_json(f"{base_url}/ct/v1/get-entries?start={cur}&end={batch_end}", timeout=12.0)
        if status == 429:
            retries_429 += 1
            if retries_429 > 4 or (deadline_ts and time.time() + 2.0 >= deadline_ts):
                break
            time.sleep(min(4.0, 0.8 * retries_429))
            continue
        retries_429 = 0
        ents = (doc or {}).get("entries") or []
        if not ents:
            break
        for e in ents:
            scanned += 1
            for dn in parse_san_from_der_safe(e):
                if RELAY_HOST_RE.search(dn):
                    nd = D100.normalize_domain(dn)
                    if nd:
                        hits.add(nd)
        cur += len(ents)
        if pace_s:
            time.sleep(pace_s)
    return cur, scanned, hits


def parse_san_from_der_safe(entry: dict[str, Any]) -> list[str]:
    out: list[str] = []
    for raw in parse_ct_entry_sans(entry):
        dn = raw.strip().lower().strip(".").lstrip("*.")
        if dn and "." in dn:
            out.append(dn)
    return out


def run_cycle(args: argparse.Namespace, ckpt: dict[str, int]) -> dict[str, Any]:
    t0 = time.time()
    deadline_ts = t0 + max(15.0, float(args.batch_seconds))
    existing = set(R.read_seeds())
    known_roots = {D100.root_of(d) for d in existing}
    selected_logs = [x for x in CT_LOGS if not args.logs or x[0] in args.logs]

    total_scanned = 0
    all_hits: set[str] = set()
    per_log: dict[str, Any] = {}
    with ThreadPoolExecutor(max_workers=len(selected_logs) or 1) as ex:
        futs = {
            ex.submit(
                scan_log_window,
                name,
                url,
                ckpt.get(name),
                max_entries=args.max_entries_per_log,
                lookback=args.lookback,
                deadline_ts=deadline_ts - 15.0,
            ): name
            for name, url in selected_logs
        }
        for fut in as_completed(futs):
            name = futs[fut]
            try:
                nxt, cnt, hits = fut.result()
                ckpt[name] = nxt
                total_scanned += cnt
                all_hits.update(hits)
                per_log[name] = {"next_idx": nxt, "scanned": cnt, "hits": len(hits)}
            except Exception as e:  # noqa: BLE001
                per_log[name] = {"error": str(e)[:60]}

    fresh = D100.filter_wildcard_floods(sorted(d for d in all_hits if d not in existing), max_per_root=15)
    verified: list[dict[str, Any]] = []
    if fresh:
        with ThreadPoolExecutor(max_workers=max(1, args.workers)) as ex:
            futs = {ex.submit(D100.verify_relay, d, args.timeout): d for d in fresh[: args.max_verify]}
            for fut in as_completed(futs):
                if time.time() >= deadline_ts:
                    break
                try:
                    res = fut.result()
                except Exception:  # noqa: BLE001
                    res = None
                if res:
                    res["new_root"] = D100.root_of(res["domain"]) not in known_roots
                    verified.append(res)

    merged = D100.merge_into_seeds([r["domain"] for r in verified], "ct-radar") if args.merge_seeds and verified else 0
    if args.out_file and verified:
        op = Path(args.out_file)
        op.parent.mkdir(parents=True, exist_ok=True)
        with op.open("a", encoding="utf-8") as fh:
            for r in verified:
                fh.write(json.dumps(r, ensure_ascii=False) + "\n")

    return {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "elapsed_s": round(time.time() - t0, 1),
        "certs_scanned": total_scanned,
        "keyword_hits": len(all_hits),
        "fresh_candidates": len(fresh),
        "verified_total": len(verified),
        "verified_priced": sum(1 for r in verified if r["tier"] == "tier_a_pricing"),
        "merged_into_seeds": merged,
        "per_log": per_log,
    }


def main(argv: list[str] | None = None) -> int:
    ap = argparse.ArgumentParser(description="Planetary RFC 6962 CT Log Firehose Radar")
    ap.add_argument("--logs", nargs="*", help="subset of CT log names (default: all 4)")
    ap.add_argument("--batch-seconds", type=float, default=180.0)
    ap.add_argument("--max-entries-per-log", type=int, default=12000)
    ap.add_argument("--lookback", type=int, default=4000)
    ap.add_argument("--workers", type=int, default=12)
    ap.add_argument("--timeout", type=float, default=4.5)
    ap.add_argument("--max-verify", type=int, default=500)
    ap.add_argument("--checkpoint", default=str(DEFAULT_CKPT))
    ap.add_argument("--out-file", default="", help="append verified JSONL records here (daemon mode)")
    ap.add_argument("--merge-seeds", action="store_true")
    ap.add_argument("--daemon", action="store_true", help="run continuously in a 24/7 loop")
    ap.add_argument("--sleep-seconds", type=float, default=15.0)
    args = ap.parse_args(argv)

    ckpt_path = Path(args.checkpoint)
    ckpt: dict[str, int] = {}
    if ckpt_path.is_file():
        try:
            ckpt = json.loads(ckpt_path.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            ckpt = {}

    while True:
        report = run_cycle(args, ckpt)
        ckpt_path.parent.mkdir(parents=True, exist_ok=True)
        ckpt_path.write_text(json.dumps(ckpt, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        DEFAULT_REPORT.parent.mkdir(parents=True, exist_ok=True)
        DEFAULT_REPORT.write_text(json.dumps(report, ensure_ascii=False, indent=2) + "\n", encoding="utf-8")
        print(json.dumps(report, ensure_ascii=False), flush=True)
        if not args.daemon:
            break
        time.sleep(max(1.0, args.sleep_seconds))
    return 0


if __name__ == "__main__":
    raise SystemExit(main())
