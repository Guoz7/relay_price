"""Opt-in, read-only post-login observations. Never signs in, follows redirects or creates keys."""
from __future__ import annotations

import argparse
import base64
from contextlib import closing, contextmanager
from concurrent.futures import ThreadPoolExecutor
import hashlib
from http.client import HTTPException
from datetime import datetime, timezone
import json
import math
import os
from pathlib import Path
import re
import sqlite3
import tempfile
import time
import urllib.error
import urllib.request

ROOT = Path(__file__).resolve().parents[1]
RUNS = ROOT.parent / "procurement-runs"
VAULT = RUNS / "relay-vault" / "relay-vault-live.db"
SUB = ("/api/v1/auth/me", "/api/v1/channel-monitors", "/api/v1/channel-monitor-v2",
       "/api/v1/model-plaza", "/api/v1/channels/available", "/api/v1/usage/stats")
NEW = ("/api/uptime/status", "/api/user/self")
SECRET_RE = SECRET = re.compile(
    r"(?i)(?<![a-z0-9])sk-[a-z0-9]|bearer\s+|eyJ[\w-]+\.[\w-]+\.[\w-]+|@|"
    r'\b(?:cookies?(?:_json)?|authorization|(?:(?:access|refresh|auth)[_-]?)?token|session(?:_id)?|'
    r'api[_-]?key|password|accountSecret)"?\s*[:=]|'
    r"[a-z0-9_-]{48,}")
CHALLENGE = re.compile(r"(?i)turnstile|captcha|验证码|人机验证|cf-chl|challenge-platform|just a moment|cf-mitigated")
MON_NUM = ("availability_7d", "availability_24h", "primary_latency_ms", "primary_ping_latency_ms",
           "error_rate", "cache_rate", "uptime", "samples")
LABELS = ("name", "category", "primary_model", "model", "group", "group_name", "group_id", "status")
RATES = ("rate_multiplier", "user_rate_multiplier", "peak_rate_multiplier", "usd_to_cny_rate")
STATES = {"ok", "partial", "auth_expired", "challenge_stop", "auth_required", "forbidden",
          "redirect_stop", "origin_mismatch", "unavailable", "invalid_response", "not_collected"}


def clean(value):
    if type(value) in (int, float) and math.isfinite(value):
        return value
    if isinstance(value, str) and len(value) <= 96 and not SECRET.search(value):
        if re.fullmatch(r"[\w .:+/%()\[\]【】（）·、-]+", value):
            return value.strip()
    return None


def number(value):
    if type(value) in (int, float) and math.isfinite(value):
        return value
    if isinstance(value, str) and re.fullmatch(r"-?\d{1,12}(?:\.\d{1,12})?", value):
        return float(value)
    return None


def fields(row, labels=(), numeric=()):
    if not isinstance(row, dict):
        return {}
    out = {k: clean(row[k]) for k in labels if k in row}
    out.update({k: number(row[k]) for k in numeric if k in row})
    return {k: v for k, v in out.items() if v is not None}


def checked_json(obj, secrets=()):
    raw = json.dumps(obj, ensure_ascii=False, allow_nan=False, separators=(",", ":"))
    if SECRET.search(raw) or any(
            isinstance(s, str) and s and (s in raw if len(s) >= 6 else json.dumps(s, ensure_ascii=False) in raw)
            for s in secrets):
        raise ValueError("unsafe output blocked")
    return raw


def monitor(row):
    data = fields(row, LABELS + ("scope",), MON_NUM)
    if isinstance(row.get("status"), bool):
        data["status"] = row["status"]
    timeline = row.get("timeline")
    if isinstance(timeline, list):
        points = []
        for event in timeline[-168:]:
            if isinstance(event, dict):
                point = fields(event, ("status", "ts", "time", "timestamp", "checked_at"),
                               ("latency_ms", "ping_latency_ms", "availability", *MON_NUM))
                if point:
                    points.append(point)
            elif number(event) is not None:
                points.append(number(event))
        if points:
            data["timeline"] = points
    return data


def walk(obj, parents=None):
    """Keep context from nested category/group wrappers, never copy arbitrary reply fields."""
    if isinstance(obj, list):
        for child in obj:
            yield from walk(child, parents)
    elif isinstance(obj, dict):
        context = dict(parents or {})
        if "monitors" in obj:
            context.update(fields(obj, ("category",)))
            if clean(obj.get("name")):
                context["category"] = clean(obj["name"])
        yield {**context, **obj}
        # Sub2API schema F places the model list next to the platform groups.
        supported = obj.get("supported_models")
        if isinstance(supported, list):
            for group in obj.get("groups") or [{}]:
                if isinstance(group, dict):
                    yield from walk({**group, "models": supported}, context)
        for key in ("items", "list", "groups", "models", "platforms", "channels", "monitors", "categories", "data", "results"):
            child = obj.get(key)
            if not isinstance(child, (list, dict)):
                continue
            inherited = {**context, **fields(obj, ("currency", "group_name", "group_id"), RATES)}
            if key == "models":
                inherited["group_name"] = clean(obj.get("group_name") or obj.get("name"))
                inherited["group_id"] = clean(obj.get("group_id") or obj.get("id"))
                if type(obj.get("is_exclusive")) is bool:
                    inherited["is_exclusive"] = obj["is_exclusive"]
                if isinstance(child, list):
                    for name in child:
                        if isinstance(name, str) and clean(name):
                            yield {**inherited, "model": clean(name)}
            yield from walk(child, inherited)


def extract(path, payload, out):
    if path in (SUB[0], NEW[1]):
        if not isinstance(payload, dict):
            raise ValueError("invalid identity response")
        out.update(fields(payload, ("status",), ("balance", "concurrency", "quota")))
        groups = payload.get("allowed_groups")
        if isinstance(groups, list):
            out["allowed_groups"] = [x for g in groups if (x := clean(g.get("name") or g.get("id")
                                                                  if isinstance(g, dict) else g)) is not None]
    elif path in (SUB[1], SUB[2], NEW[0]):
        for item in walk(payload):
            if "monitors" in item or not any(k in item for k in (*MON_NUM, "status", "timeline", "primary_model")):
                continue
            record = monitor(item)
            if record:
                record["scope"] = "station/channel" if path == NEW[0] else "channel"
                record["endpoint"] = path
                out["channel_monitors"].append(record)
    elif path in (SUB[3], SUB[4]):
        if path == SUB[3]:
            out.update(fields(payload, ("currency",), ("usd_to_cny_rate",)))
        rows = []
        for item in walk(payload):
            rec = fields(item, ("id", "name", "model", "model_name", "model_id", "platform", "group_name", "group", "group_id", "currency"), RATES)
            if type(item.get("is_exclusive")) is bool:
                rec["is_exclusive"] = item["is_exclusive"]
            if rec.keys() - {"currency", "usd_to_cny_rate"}:
                rows.append(rec)
        out["model_plaza" if path == SUB[3] else "available_channels"] = rows
    else:
        out["usage_stats"] = fields(payload, (), ("total_requests", "total_tokens", "input_tokens", "output_tokens",
                                                "total_cost", "actual_cost", "today_requests", "today_cost",
                                                "cache_read_tokens", "cache_creation_tokens"))


def onboarding_fields(snapshot):
    state = snapshot.get("session_state")
    rows = snapshot.get("channel_monitors")
    data = {k: number(snapshot.get(k)) for k in ("balance", "concurrency", "usd_to_cny_rate")}
    data["session_state"] = state if state in STATES else "not_collected"
    data["channel_monitors"] = [monitor(m) for m in rows if isinstance(m, dict)] if isinstance(rows, list) else []
    checked_json(data)
    return data


def l1_snapshot(snapshot):
    """Public projection, without wallet, account, usage, verdict or scoring fields."""
    data = onboarding_fields(snapshot)
    result = {"source_type": "site_self_monitor", "tier": "L1", "label": "站方自报",
              "observed_at": clean(snapshot.get("observed_at")),
              "channel_monitors": data["channel_monitors"], "concurrency": data["concurrency"]}
    checked_json(result)
    return result


def display_observations(data_dir, spot_paths=()):
    """Load explicitly selected offline evidence, never feed it to verification or scoring."""
    views = {}
    public = data_dir / "postlogin-l1.json"
    if public.is_file():
        for domain, snapshot in json.loads(public.read_bytes())["stations"].items():
            if valid_host(domain) and snapshot.get("source_type") == "site_self_monitor":
                views[domain] = {"site_self_monitor": l1_snapshot(snapshot)}
    for path in spot_paths:
        doc = json.loads(Path(path).read_bytes())
        rows = doc if isinstance(doc, list) else doc.get("results", doc.get("stations", []))
        generated = clean(doc.get("generated_at")) if isinstance(doc, dict) else None
        if isinstance(rows, dict):
            rows = [dict(record, domain=d) for d, record in rows.items()]
        for row in rows:
            domain = row.get("domain")
            if not valid_host(domain):
                continue
            metrics = fields(row, (), ("iq_score", "auth_score", "reasoning_tokens", "svg_elements", "ttfb_ms"))
            for key, alias in (("iq", "iq_score"), ("auth", "auth_score"), ("rt", "reasoning_tokens"),
                               ("ttft_p50_ms", "ttft_ms"), ("tps_gen_p50", "tps")):
                if number(row.get(key)) is not None:
                    metrics[alias] = number(row[key])
            if "stream_attempts" in row:
                n, ok = row.get("stream_attempts"), row.get("stream_ok")
                if type(n) is not int or n <= 0:
                    continue
                kind = "三连探针" if n == 3 else "流式探针"
                metrics["samples"] = n
                if type(ok) is int and 0 <= ok <= n:
                    metrics["success_rate"] = ok / n
            elif "svg_elements" in row or "svg_chars" in row or Path(path).name == "pelican-results.json":
                kind = "Pelican"
                metrics["samples"] = 1
                if type(row.get("ok")) is bool:
                    metrics["success_rate"] = int(row["ok"])
            elif "iq_score" in metrics or "auth_score" in metrics:
                kind = "l2_iq"
                metrics["samples"] = 1
                if row.get("level") in ("pass", "warn", "fail"):
                    metrics["result"] = row["level"]
            else:
                continue
            event = {"source_type": "self_probe", "kind": kind, "metrics": metrics,
                     "verified_at": clean(row.get("probed_at")) or generated,
                     "model": clean(row.get("model")), "group": clean(row.get("group"))}
            checked_json(event)
            views.setdefault(domain, {}).setdefault("spots", []).append(event)
    return views


def valid_host(host):
    if not isinstance(host, str) or not re.fullmatch(
            r"(?=.{1,253}$)(?:[a-z0-9-]{1,63}\.)+(?:[a-z]{2,63}|xn--[a-z0-9-]{1,59})", host):
        return False
    return not host.endswith((".local", ".localhost")) and not SECRET.search(host)


class NoRedirect(urllib.request.HTTPRedirectHandler):
    def redirect_request(self, *args, **kwargs):
        return None


def fetch(url, headers, proxy, timeout):
    opener = urllib.request.build_opener(urllib.request.ProxyHandler({"https": proxy} if proxy else {}),
                                           NoRedirect())
    try:
        response = opener.open(urllib.request.Request(url, headers=headers, method="GET"), timeout=timeout)
    except urllib.error.HTTPError as exc:
        response = exc
    with response:
        if response.code == 401 or 300 <= response.code < 400:
            return response.code, ""
        if response.headers.get("cf-mitigated") == "challenge":
            return response.code, "cf-mitigated"
        return response.code, response.read(4_194_304).decode("utf-8", "replace")


def session_token(value):
    """Reject malformed bearer values and locally expired JWTs. No token refresh."""
    if not isinstance(value, str):
        return ""
    token = re.sub("^Bearer +", "", value.strip(), flags=re.I)
    if (not re.fullmatch(r"[a-zA-Z0-9._~+/-]+=*", token)
            or token.lower().startswith("sk-") or token.lower() in {"null", "undefined", "bearer"}):
        return ""
    if token.startswith("eyJ") and token.count(".") == 2:
        try:
            claims = json.loads(base64.urlsafe_b64decode(token.split(".")[1] + "==="))
            if not isinstance(claims, dict) or ("exp" in claims and not float(claims["exp"]) > time.time()):
                return ""
        except (ValueError, TypeError, OverflowError, RecursionError):
            return ""
    return token


def headers_for(row, domain):
    headers = {"Accept": "application/json"}
    token = session_token(row.get("access_token") or row.get("token"))
    if token:
        headers["Authorization"] = "Bearer " + token
    cookies = row.get("cookies_json") or row.get("cookies") or []
    if isinstance(cookies, str):
        try:
            cookies = json.loads(cookies)
        except (ValueError, RecursionError):
            cookies = []
    pairs = []
    if isinstance(cookies, dict):
        cookies = [{"name": k, "value": v} for k, v in cookies.items()]
    if isinstance(cookies, list):
        for c in cookies:
            if not isinstance(c, dict) or str(c.get("domain") or domain).lower().lstrip(".") != domain:
                continue
            if c.get("path", "/") not in ("/", "/api", "/api/"):
                continue
            try:
                expiry = float(c.get("expires", c.get("expirationDate", -1)))
            except (ValueError, TypeError, OverflowError):
                continue
            if not math.isfinite(expiry) or 0 <= expiry <= time.time():
                continue
            if (isinstance(c.get("name"), str) and isinstance(c.get("value"), str)
                    and re.fullmatch(r"[a-zA-Z0-9_.-]+", c["name"])
                    and re.fullmatch(r"[\x21-\x3a\x3c-\x7e]+", c["value"])):
                pairs.append(f"{c['name']}={c['value']}")
    raw = row.get("cookie") or "; ".join(pairs)
    if isinstance(raw, str) and re.fullmatch(r"[ -~]+", raw):
        headers["Cookie"] = raw
    if str(row.get("user_id") or "").isdigit() and (row.get("system_type") or row.get("system")) == "new-api":
        headers["New-Api-User"] = str(row["user_id"])
    return headers


def collect(row, proxy=None, timeout=10, request=fetch):
    domain = str(row.get("domain") or "").strip().lower()
    system = row.get("system_type") or row.get("system") or row.get("arch")
    out = {"domain": domain, "observed_at": datetime.now(timezone.utc).isoformat(timespec="seconds"),
           "session_state": "not_collected", "channel_monitors": [], "endpoints": {}}
    if not valid_host(domain):
        raise ValueError("invalid registered domain")
    if system not in ("new-api", "sub2api"):
        return out
    out["system_type"] = system
    origin = f"https://{domain}"
    if any(str(row[key]).lower().rstrip("/") != origin for key in ("origin", "gateway_url") if row.get(key)):
        out["session_state"] = "origin_mismatch"
        return out
    try:
        headers = headers_for(row, domain)
    except (TypeError, ValueError):
        out["session_state"] = "invalid_response"
        return out
    auth = "Authorization" in headers or "Cookie" in headers
    if system == "sub2api" and not auth:
        out["session_state"] = "auth_required"
        return out
    out["session_state"] = "ok" if auth else "auth_required"
    for path in SUB if system == "sub2api" else NEW:
        public = path == NEW[0]
        if not auth and not public:
            break
        try:
            code, body = request(origin + path, {"Accept": "application/json"} if public else headers, proxy, timeout)
            out["endpoints"][path] = code
            if code == 401:
                out["session_state"] = "auth_expired"
                break
            if 300 <= code < 400:
                out["session_state"] = "redirect_stop"
                break
            if CHALLENGE.search(body):
                out["session_state"] = "challenge_stop"
                break
            if code in (403, 429):
                out["session_state"] = "forbidden"
                break
            if code != 200:
                out["session_state"] = "partial"
                if path == SUB[0]:
                    break
                continue
            reply = json.loads(body)
            if isinstance(reply, dict):
                if str(reply.get("code")) == "401":
                    out["session_state"] = "auth_expired"
                    break
                if reply.get("success") is False or reply.get("code") not in (None, 0, "0", 200, "200"):
                    raise ValueError("invalid envelope")
            payload = reply.get("data", reply) if isinstance(reply, dict) else reply
            if not isinstance(payload, (dict, list)):
                raise ValueError("invalid payload")
            extract(path, payload, out)
        except (OSError, HTTPException, ValueError, TypeError, RecursionError, OverflowError):
            out["endpoints"][path] = "unavailable"
            out["session_state"] = "partial"
            if path == SUB[0]:
                break
    secrets = [headers.get("Authorization", "")[7:], *[p.partition("=")[2] for p in headers.get("Cookie", "").split(";")]]
    checked_json(out, secrets)
    return out


@contextmanager
def open_vault(db):
    with closing(sqlite3.connect(db.resolve().as_uri() + "?mode=ro", uri=True)) as conn:
        conn.execute("PRAGMA query_only = ON")
        conn.row_factory = sqlite3.Row
        yield conn


def targets(text):
    if "," not in text and Path(text).is_file():
        text = Path(text).read_text(encoding="utf-8-sig")
    domains = {d.lower() for d in re.split(r"[\s,]+", text) if d}
    if not domains or not all(map(valid_host, domains)):
        raise ValueError("bad targets")
    return domains


def exact_origin(row):
    return (valid_host(row["domain"]) and
            (row.get("origin") or "").lower().rstrip("/") == "https://" + row["domain"])


def eligible(row):
    if row.get("status") != "LOGGED_IN" or row.get("system_type") not in ("new-api", "sub2api"):
        return False
    return bool({"Authorization", "Cookie"} & headers_for(row, row["domain"]).keys())


def accounts(db, path, domains, *, strict=False):
    if path:
        doc = json.loads(path.read_bytes())
        if isinstance(doc, dict):
            doc = doc.get("accounts", doc.get("stations", doc.get("targets", doc)))
        if isinstance(doc, dict):
            doc = [dict(item, domain=host) for host, item in doc.items() if isinstance(item, dict)]
        return [r for r in doc if isinstance(r, dict) and r.get("domain") in domains]
    with open_vault(db) as conn:
        columns = {r["name"] for r in conn.execute("PRAGMA table_info(stations)")}
        # Legacy, offline registrations predate status. The live CLI always requires it.
        if strict and "status" not in columns:
            raise ValueError("missing status")
        fields = [k for k in ("domain", "origin", "system_type", "user_id", "access_token", "cookies_json",
                              "status") if k in columns]
        sql = "SELECT " + ",".join(fields) + " FROM stations WHERE domain IN (SELECT value FROM json_each(?))"
        rows = [dict(r) for r in conn.execute(sql + " ORDER BY domain", (json.dumps(sorted(domains)),))]
        if strict and (len(rows) != len(domains) or {r["domain"] for r in rows} != domains):
            raise ValueError("missing or duplicate registration")
        return [row for row in rows if "status" not in columns or
                (eligible(row) and (not strict or exact_origin(row)))]


def shard_id(domain):
    """Same bucket as tools/build.py::_shard_id. MD5 is only used for partitioning."""
    return f"{hashlib.md5(domain.encode('utf-8'), usedforsecurity=False).digest()[0] % 64:02x}"


def l1_files(stations, public, shard_dir, merge=False):
    """The monolith is authoritative. Publish the index last, after all 64 buckets."""
    views = {}
    if merge and public.exists():
        existing = json.loads(public.read_bytes())["stations"]
        checked_json(existing)
        for domain, snapshot in existing.items():
            if not valid_host(domain) or snapshot.get("source_type") != "site_self_monitor":
                raise ValueError("bad L1 input")
            views[domain] = l1_snapshot(snapshot)
    elif merge and shard_dir and any(shard_dir.glob("??.json")):
        raise ValueError("missing authoritative L1 file")
    for domain, report in stations.items():
        if not valid_host(domain):
            raise ValueError("invalid domain")
        snapshot = l1_snapshot(report)
        if (report.get("session_state") not in (None, "ok") and not snapshot["channel_monitors"]
                and snapshot["concurrency"] is None):
            continue  # a failed request is not a new observation
        views[domain] = snapshot
    views = dict(sorted(views.items()))
    files = {public: checked_json({"stations": views})}
    if shard_dir:
        shards = {f"{i:02x}": {} for i in range(64)}
        for domain, view in views.items():
            shards[shard_id(domain)][domain] = view
        for key, bucket in shards.items():
            path = shard_dir / (key + ".json")
            if path == public:
                raise ValueError("conflicting shard destination")
            files[path] = checked_json({"stations": bucket})
        files[public.with_suffix(".index.json")] = checked_json({
            "hash": "md5(utf8(domain))[0] % 64", "shard_count": 64, "station_count": len(views),
            "shard_dir": Path(os.path.relpath(shard_dir, public.parent)).as_posix(),
            "shards": {k + ".json": len(v) for k, v in shards.items()}})
    return files


def write_files(files, replace=()):
    """Validate destinations first. Single writer, atomic per-file replacement."""
    if len({p.resolve() for p in files}) != len(files):
        raise ValueError("conflicting destinations")
    for dest in files:
        if dest.is_symlink() or (dest.exists() and (dest not in replace or not dest.is_file())):
            raise FileExistsError("unsafe destination")
    for dest, text in files.items():
        data = (text + "\n").encode("utf-8")
        dest.parent.mkdir(parents=True, exist_ok=True)
        if dest not in replace:
            with dest.open("xb") as handle:
                handle.write(data)
            continue
        if dest.exists() and dest.read_bytes() == data:
            continue
        temp = tempfile.NamedTemporaryFile(dir=dest.parent, delete=False)
        path = Path(temp.name)
        try:
            with temp:
                temp.write(data)
            path.replace(dest)
        finally:
            path.unlink(missing_ok=True)


def main():
    parser = argparse.ArgumentParser(description=__doc__)
    source = parser.add_mutually_exclusive_group()
    source.add_argument("--vault-db", type=Path, default=VAULT)
    source.add_argument("--accounts-json", type=Path)
    parser.add_argument("--targets", required=True, help="allowed domains, comma separated or one per line in a file")
    parser.add_argument("--proxy")
    parser.add_argument("--workers", type=int, choices=range(1, 17), default=3)
    parser.add_argument("--timeout", type=int, choices=range(1, 61), default=10)
    parser.add_argument("--out", type=Path)
    parser.add_argument("--l1-out", type=Path, help="optional public-only projection for build.py")
    parser.add_argument("--shard-dir", type=Path, help="64 buckets, default <l1-out stem>-shards")
    parser.add_argument("--merge-existing", action="store_true", help="merge into an existing L1 monolith")
    parser.add_argument("--dry-run", action="store_true", help="check scope without network or writes")
    args = parser.parse_args()
    try:
        domains = targets(args.targets)
        rows = accounts(args.vault_db, args.accounts_json, domains, strict=True)
        if args.accounts_json and (len(rows) != len(domains) or {r["domain"] for r in rows} != domains):
            raise ValueError("missing or duplicate registration")
        if args.shard_dir and not args.l1_out:
            args.l1_out = args.shard_dir.parent / "postlogin-l1.json"
        if args.merge_existing and not args.l1_out:
            raise ValueError("need L1 destination")
        if args.dry_run:
            print(f"eligible={len(rows)} skipped={len(domains)-len(rows)} requests=0")
            return
        if not rows:
            raise ValueError("no eligible targets")
        out = args.out or RUNS / "postlogin" / datetime.now(timezone.utc).strftime("%Y%m%dT%H%M%S%fZ.json")
        with ThreadPoolExecutor(max_workers=args.workers) as pool:
            reports = list(pool.map(lambda row: collect(row, args.proxy, args.timeout), rows))
        stations = {r["domain"]: r for r in reports}
        files = {}
        if args.l1_out:
            shards = args.shard_dir or args.l1_out.with_name(args.l1_out.stem + "-shards")
            files = l1_files(stations, args.l1_out, shards, args.merge_existing)
        if out in files or any(p.resolve() in {args.vault_db.resolve(), (args.accounts_json or args.vault_db).resolve()}
                               for p in files):
            raise ValueError("conflicting output")
        write_files({out: checked_json({"stations": stations}), **files}, files if args.merge_existing else ())
        print(f"stations={len(stations)} skipped={len(domains)-len(rows)} shards={64 if files else 0}")
    except Exception:
        parser.exit(2, "Collection stopped. Check target scope, inputs, output paths and redaction.\n")


if __name__ == "__main__":
    main()
