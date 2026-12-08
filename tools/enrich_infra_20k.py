#!/usr/bin/env python3
"""High-speed zero-intrusion network infrastructure, TLS, ASN/Region, API protocol stack,
and multi-dimensional owner-cluster profiler for 20,000+ verified AI API relay stations.

Outputs:
  - data/infra-profile.json     (per-station CDN, ASN, country, TLS, H3, CORS, Responses/Claude/Gemini)
  - data/owner-clusters-v2.json (high-precision multi-signal same-owner clusters excluding shared CDNs)

Usage:
  py -3.12 tools/enrich_infra_20k.py --concurrency 180 --proxy http://127.0.0.1:7890
"""
from __future__ import annotations

import argparse
import asyncio
import json
import os
import random
import re
import socket
import ssl
import struct
import sys
import time
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
DATA = ROOT / "data"
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import psl  # noqa: E402

OUT_INFRA = DATA / "infra-profile.json"
OUT_CLUSTERS = DATA / "owner-clusters-v2.json"

DNS_SERVERS = ("1.1.1.1", "8.8.8.8", "223.5.5.5")

# ASNs known to be shared CDN / Edge / PaaS proxies (NEVER treat shared IP as same-owner!)
SHARED_CDN_ASNS: set[int] = {
    13335, 209242,          # Cloudflare
    54113,                  # Fastly
    20940, 16625, 35994,    # Akamai
    200325,                 # Bunny
    199524,                 # Gcore
    57724,                  # DDoS-Guard
    19551,                  # Incapsula / Imperva
    30148,                  # Sucuri
    15133,                  # Edgio / Edgecast
    209242,                 # Cloudflare Spectrum
    396982,                 # Google Cloud LB (often shared PaaS)
    16509,                  # AWS CloudFront / Vercel / shared ALB (only exclude IP-cluster if CDN header/cname)
    132203,                 # Tencent EdgeOne (check CNAME/headers too)
    45102, 37963,           # Alibaba Cloud (CDN/ESA vs ECS distinguished via CNAME/headers)
}

ALWAYS_CDN_ASNS: set[int] = {
    13335, 209242, 54113, 20940, 16625, 35994, 200325, 199524, 57724, 19551, 30148, 15133,
}

ASN_CLOUD_LABELS: list[tuple[set[int], str, bool]] = [
    ({13335, 209242}, "Cloudflare", True),
    ({54113}, "Fastly CDN", True),
    ({20940, 16625, 35994}, "Akamai", True),
    ({200325}, "Bunny CDN", True),
    ({199524}, "Gcore CDN", True),
    ({57724}, "DDoS-Guard", True),
    ({19551}, "Imperva CDN", True),
    ({45102, 37963, 45103, 24429}, "阿里云", False),
    ({132203, 45090, 132591}, "腾讯云", False),
    ({136907, 55990}, "华为云", False),
    ({138949, 150436, 396986}, "火山引擎", False),
    ({16509, 14618}, "AWS", False),
    ({15169, 396982}, "Google Cloud", False),
    ({8075}, "Azure", False),
    ({31898}, "Oracle Cloud", False),
    ({14061}, "DigitalOcean", False),
    ({24940}, "Hetzner", False),
    ({16276}, "OVHcloud", False),
    ({20473}, "Vultr", False),
    ({63949}, "Linode", False),
    ({906, 54574}, "DMIT", False),
    ({25820}, "搬瓦工/IT7", False),
    ({36352}, "RackNerd", False),
    ({135377}, "UCloud", False),
    ({21859}, "Zenlayer", False),
    ({4134, 4809}, "中国电信", False),
    ({4837, 9929}, "中国联通", False),
    ({9808, 58453}, "中国移动", False),
    ({137409, 138997, 139341}, "香港/亚太机房", False),
]

COUNTRY_LABELS: dict[str, str] = {
    "CN": "中国大陆", "HK": "中国香港", "TW": "中国台湾", "MO": "中国澳门",
    "SG": "新加坡", "JP": "日本", "KR": "韩国", "US": "美国", "CA": "加拿大",
    "DE": "德国", "NL": "荷兰", "GB": "英国", "FR": "法国", "AU": "澳大利亚",
    "IN": "印度", "RU": "俄罗斯", "FI": "芬兰", "SE": "瑞典", "CH": "瑞士",
    "IE": "爱尔兰", "MY": "马来西亚", "VN": "越南", "TH": "泰国", "ID": "印度尼西亚",
}

GENERIC_TG_BLOCKLIST = {
    "newapi", "oneapi", "one_api", "new_api", "openai", "anthropic", "claude",
    "chatgpt", "deepseek", "gemini", "google", "github", "telegram", "s", "addstickers",
    "share", "proxy", "socks", "iv", "joinchat", "botfather", "api", "support",
}


# ------------------------------------------------------------------ raw UDP DNS
def _build_dns_query(name: str, qtype: int, tid: int) -> bytes:
    hdr = struct.pack("!HHHHHH", tid, 0x0100, 1, 0, 0, 0)
    labels = []
    for part in name.strip(".").split("."):
        b = part.encode("ascii", "ignore")[:63]
        labels.append(bytes([len(b)]) + b)
    return hdr + b"".join(labels) + b"\x00" + struct.pack("!HH", qtype, 1)


def _skip_dns_name(data: bytes, off: int) -> int:
    n = len(data)
    while off < n:
        ln = data[off]
        if ln == 0:
            return off + 1
        if (ln & 0xC0) == 0xC0:
            return off + 2
        off += ln + 1
    return n


def _read_dns_name(data: bytes, off: int, depth: int = 0) -> tuple[str, int]:
    if depth > 10:
        return "", off
    parts: list[str] = []
    n = len(data)
    jumped = False
    orig_next = off
    while off < n:
        ln = data[off]
        if ln == 0:
            if not jumped:
                orig_next = off + 1
            break
        if (ln & 0xC0) == 0xC0:
            if off + 1 >= n:
                break
            ptr = ((ln & 0x3F) << 8) | data[off + 1]
            if not jumped:
                orig_next = off + 2
                jumped = True
            off = ptr
            depth += 1
            if depth > 12:
                break
        else:
            off += 1
            parts.append(data[off:off + ln].decode("ascii", "ignore"))
            off += ln
            if not jumped:
                orig_next = off
    return ".".join(parts).lower(), orig_next


def _parse_dns_reply(data: bytes) -> tuple[int, list[str], list[str], list[str]]:
    if len(data) < 12:
        return 0, [], [], []
    tid, _flags, qd, an, _ns, _ar = struct.unpack("!HHHHHH", data[:12])
    off = 12
    for _ in range(qd):
        off = _skip_dns_name(data, off) + 4
    ips: list[str] = []
    cnames: list[str] = []
    txts: list[str] = []
    n = len(data)
    for _ in range(an):
        if off >= n:
            break
        off = _skip_dns_name(data, off)
        if off + 10 > n:
            break
        rtype, _rcls, _ttl, rdlen = struct.unpack("!HHIH", data[off:off + 10])
        off += 10
        if off + rdlen > n:
            break
        if rtype == 1 and rdlen == 4:
            ips.append(socket.inet_ntoa(data[off:off + 4]))
        elif rtype == 5:
            cn, _ = _read_dns_name(data, off)
            if cn:
                cnames.append(cn)
        elif rtype == 16:
            i = off
            end = off + rdlen
            segs = []
            while i < end:
                slen = data[i]
                i += 1
                segs.append(data[i:i + slen].decode("utf-8", "ignore"))
                i += slen
            txts.append("".join(segs))
        off += rdlen
    return tid, ips, cnames, txts


class AsyncUdpDns(asyncio.DatagramProtocol):
    def __init__(self) -> None:
        self.transport: asyncio.DatagramTransport | None = None
        self.pending: dict[int, asyncio.Future[tuple[list[str], list[str], list[str]]]] = {}

    def connection_made(self, transport: asyncio.BaseTransport) -> None:
        self.transport = transport  # type: ignore[assignment]

    def datagram_received(self, data: bytes, addr: Any) -> None:
        tid, ips, cnames, txts = _parse_dns_reply(data)
        fut = self.pending.pop(tid, None)
        if fut and not fut.done():
            fut.set_result((ips, cnames, txts))

    async def query(self, name: str, qtype: int, timeout: float = 2.0) -> tuple[list[str], list[str], list[str]]:
        if not self.transport:
            return [], [], []
        loop = asyncio.get_running_loop()
        for attempt, srv in enumerate(DNS_SERVERS):
            for _ in range(3):
                tid = random.randint(1, 65534)
                if tid not in self.pending:
                    break
            fut: asyncio.Future[tuple[list[str], list[str], list[str]]] = loop.create_future()
            self.pending[tid] = fut
            try:
                pkt = _build_dns_query(name, qtype, tid)
                self.transport.sendto(pkt, (srv, 53))
                res = await asyncio.wait_for(fut, timeout=timeout)
                if res[0] or res[1] or res[2]:
                    return res
            except Exception:
                self.pending.pop(tid, None)
            if attempt >= 1:
                break
        return [], [], []


async def resolve_dns_and_asn_doh(
    domains: list[str],
    proxy_host: str | None,
    proxy_port: int | None,
    workers: int = 80,
) -> dict[str, dict[str, Any]]:
    """100% encrypted DNS-over-HTTPS (Cloudflare + Google DoH over pooled keep-alive TLS connections)
    immune to ISP/GFW UDP port-53 DNS poisoning! Resolves A, CNAME, and Team Cymru ASN/Country TXT."""
    endpoints = [
        ("cloudflare-dns.com", "/dns-query?name={name}&type={rtype}"),
        ("dns.google", "/resolve?name={name}&type={rtype}"),
    ]

    async def _run_batch(items: list[tuple[str, str]]) -> dict[tuple[str, str], tuple[list[str], list[str], list[str]]]:
        q: asyncio.Queue[tuple[str, str] | None] = asyncio.Queue()
        for it in items:
            q.put_nowait(it)
        for _ in range(workers):
            q.put_nowait(None)
        results: dict[tuple[str, str], tuple[list[str], list[str], list[str]]] = {}

        async def _worker(wid: int) -> None:
            doh_host, tmpl = endpoints[wid % len(endpoints)]
            r = w = None

            async def _conn() -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
                nonlocal r, w
                if r is not None and w is not None and not w.is_closing() and not r.at_eof():
                    return r, w
                r, w, _, _ = await _open_tls_conn(doh_host, None, proxy_host, proxy_port, timeout=7.0)
                return r, w

            while True:
                item = await q.get()
                if item is None:
                    break
                name, rtype = item
                path = tmpl.format(name=name, rtype=rtype)
                for attempt in range(2):
                    try:
                        r, w = await _conn()
                        code, rh, body = await _http_req(
                            r, w, doh_host, "GET", path,
                            extra_headers={"Accept": "application/dns-json"},
                            timeout=6.0,
                        )
                        if rh.get("connection", "").lower() == "close" or rh.get("_dirty"):
                            try:
                                w.close()
                            except Exception:
                                pass
                            r = w = None
                        if code == 200 and body:
                            j = json.loads(body.decode("utf-8", "ignore"))
                            ips: list[str] = []
                            cnames: list[str] = []
                            txts: list[str] = []
                            for ans in j.get("Answer") or []:
                                if not isinstance(ans, dict):
                                    continue
                                at = ans.get("type")
                                ad = str(ans.get("data") or "").strip()
                                if at == 1 and re.match(r"^\d+\.\d+\.\d+\.\d+$", ad):
                                    ips.append(ad)
                                elif at == 5 and ad:
                                    cnames.append(ad.rstrip(".").lower())
                                elif at == 16 and ad:
                                    txts.append(ad.strip('"'))
                            results[item] = (ips, cnames, txts)
                            break
                    except Exception:
                        if w:
                            try:
                                w.close()
                            except Exception:
                                pass
                        r = w = None
                        if attempt == 0:
                            doh_host, tmpl = endpoints[(wid + 1) % len(endpoints)]
            if w:
                try:
                    w.close()
                except Exception:
                    pass

        await asyncio.gather(*(_worker(i) for i in range(workers)))
        return results

    t0 = time.perf_counter()
    a_res = await _run_batch([(d, "A") for d in domains])
    ok_a = sum(1 for v in a_res.values() if v[0])
    print(f"[infra-doh] Encrypted DoH A/CNAME resolved {ok_a}/{len(domains)} in {time.perf_counter()-t0:.1f}s", flush=True)

    # Dedupe /24 prefixes for Team Cymru origin ASN TXT lookup (also via encrypted DoH!)
    prefix_rep: dict[str, str] = {}
    for ips, _cns, _txts in a_res.values():
        if ips:
            ip = ips[0]
            parts = ip.split(".")
            if len(parts) == 4:
                p24 = ".".join(parts[:3])
                if p24 not in prefix_rep:
                    prefix_rep[p24] = ip

    t1 = time.perf_counter()
    origin_queries = [(f"{'.'.join(reversed(ip.split('.')))}.origin.asn.cymru.com", "TXT") for ip in prefix_rep.values()]
    origin_res = await _run_batch(origin_queries)
    prefix_res: dict[str, tuple[int | None, str | None]] = {}
    for p24, ip in prefix_rep.items():
        qname = f"{'.'.join(reversed(ip.split('.')))}.origin.asn.cymru.com"
        _, _, txts = origin_res.get((qname, "TXT"), ([], [], []))
        if txts:
            parts = [x.strip() for x in txts[0].split("|")]
            asn_num = None
            if parts and parts[0]:
                m = re.match(r"(\d+)", parts[0])
                if m:
                    asn_num = int(m.group(1))
            cc = parts[2].upper() if len(parts) >= 3 and len(parts[2]) == 2 else None
            prefix_res[p24] = (asn_num, cc)

    asns = sorted({a for a, _ in prefix_res.values() if a})
    asn_queries = [(f"AS{a}.asn.cymru.com", "TXT") for a in asns]
    asn_txt_res = await _run_batch(asn_queries)
    asn_org: dict[int, tuple[str, str | None]] = {}
    for a in asns:
        _, _, txts = asn_txt_res.get((f"AS{a}.asn.cymru.com", "TXT"), ([], [], []))
        if txts:
            parts = [x.strip() for x in txts[0].split("|")]
            cc = parts[1].upper() if len(parts) >= 2 and len(parts[1]) == 2 else None
            org = parts[4] if len(parts) >= 5 else ""
            org = re.sub(r",\s*[A-Z]{2}$", "", org).strip()
            if " - " in org:
                org = org.split(" - ", 1)[1].strip() or org
            asn_org[a] = (org[:64], cc)

    print(f"[infra-doh] Cymru ASN resolved {len(prefix_res)} /24 prefixes & {len(asn_org)} ASNs in {time.perf_counter()-t1:.1f}s", flush=True)

    out: dict[str, dict[str, Any]] = {}
    for d in domains:
        ips, cnames, _ = a_res.get((d, "A"), ([], [], []))
        ip = ips[0] if ips else None
        asn = cc = org = None
        if ip:
            p24 = ".".join(ip.split(".")[:3])
            asn, cc = prefix_res.get(p24, (None, None))
            if asn and asn in asn_org:
                org, org_cc = asn_org[asn]
                if not cc:
                    cc = org_cc
        out[d] = {
            "ip": ip,
            "cnames": cnames[:3],
            "asn": asn,
            "asnOrg": org,
            "country": cc,
        }
    return out


async def resolve_dns_and_asn(domains: list[str], concurrency: int = 240) -> dict[str, dict[str, Any]]:
    loop = asyncio.get_running_loop()
    transport, proto = await loop.create_datagram_endpoint(AsyncUdpDns, local_addr=("0.0.0.0", 0))
    sem = asyncio.Semaphore(concurrency)
    dom_dns: dict[str, tuple[list[str], list[str]]] = {}

    async def _res_a(d: str) -> None:
        async with sem:
            ips, cnames, _ = await proto.query(d, 1, timeout=2.2)
            dom_dns[d] = (ips, cnames)

    t0 = time.perf_counter()
    await asyncio.gather(*(_res_a(d) for d in domains))
    print(f"[infra] DNS A/CNAME resolved {sum(1 for ips, _ in dom_dns.values() if ips)}/{len(domains)} in {time.perf_counter()-t0:.1f}s", flush=True)

    # Unique /24 prefix deduplication for Team Cymru origin ASN lookup (massive speedup!)
    ip_to_info: dict[str, tuple[int | None, str | None]] = {}
    prefix_rep: dict[str, str] = {}
    for ips, _ in dom_dns.values():
        if ips:
            ip = ips[0]
            parts = ip.split(".")
            if len(parts) == 4:
                p24 = ".".join(parts[:3])
                if p24 not in prefix_rep:
                    prefix_rep[p24] = ip

    prefix_res: dict[str, tuple[int | None, str | None]] = {}

    async def _res_origin(p24: str, ip: str) -> None:
        rev = ".".join(reversed(ip.split(".")))
        async with sem:
            _, _, txts = await proto.query(f"{rev}.origin.asn.cymru.com", 16, timeout=2.5)
        if txts:
            parts = [x.strip() for x in txts[0].split("|")]
            asn_num = None
            if parts and parts[0]:
                m = re.match(r"(\d+)", parts[0])
                if m:
                    asn_num = int(m.group(1))
            cc = parts[2].upper() if len(parts) >= 3 and len(parts[2]) == 2 else None
            prefix_res[p24] = (asn_num, cc)

    t1 = time.perf_counter()
    await asyncio.gather(*(_res_origin(p24, ip) for p24, ip in prefix_rep.items()))
    asns = sorted({a for a, _ in prefix_res.values() if a})
    asn_org: dict[int, tuple[str, str | None]] = {}

    async def _res_asn(a: int) -> None:
        async with sem:
            _, _, txts = await proto.query(f"AS{a}.asn.cymru.com", 16, timeout=2.5)
        if txts:
            parts = [x.strip() for x in txts[0].split("|")]
            cc = parts[1].upper() if len(parts) >= 2 and len(parts[1]) == 2 else None
            org = parts[4] if len(parts) >= 5 else ""
            # Clean trailing ", US" and long noise
            org = re.sub(r",\s*[A-Z]{2}$", "", org).strip()
            if " - " in org:
                org = org.split(" - ", 1)[1].strip() or org
            asn_org[a] = (org[:64], cc)

    await asyncio.gather(*(_res_asn(a) for a in asns))
    transport.close()
    print(f"[infra] Cymru ASN resolved {len(prefix_res)} /24 prefixes & {len(asn_org)} ASNs in {time.perf_counter()-t1:.1f}s", flush=True)

    out: dict[str, dict[str, Any]] = {}
    for d in domains:
        ips, cnames = dom_dns.get(d, ([], []))
        ip = ips[0] if ips else None
        asn = None
        cc = None
        org = None
        if ip:
            p24 = ".".join(ip.split(".")[:3])
            asn, cc = prefix_res.get(p24, (None, None))
            if asn and asn in asn_org:
                org, org_cc = asn_org[asn]
                if not cc:
                    cc = org_cc
        out[d] = {
            "ip": ip,
            "cnames": cnames[:3],
            "asn": asn,
            "asnOrg": org,
            "country": cc,
        }
    return out


# ------------------------------------------------------------------ CDN & TLS helpers
def detect_cdn_and_cloud(dns_rec: dict[str, Any], headers: dict[str, str]) -> tuple[str | None, bool]:
    """Return (provider_label, is_cdn_proxy)."""
    cnames = " ".join(dns_rec.get("cnames") or []).lower()
    asn = dns_rec.get("asn")
    srv = (headers.get("server") or "").lower()
    via = (headers.get("via") or "").lower()
    hkeys = set(headers.keys())

    # 1. Explicit CDN / Edge headers & CNAMEs first (highest accuracy)
    if "cf-ray" in hkeys or "cloudflare" in srv or ".cloudflare." in cnames or ".cdn.cloudflare.net" in cnames:
        return "Cloudflare", True
    if "eo-log-uuid" in hkeys or ".eo-edge." in cnames or ".eo." in cnames or "edgeone" in srv:
        return "腾讯云 EdgeOne", True
    if "x-nws-log-uuid" in hkeys or ".cdn.dnsv1." in cnames or ".tcdn." in cnames:
        return "腾讯云 CDN", True
    if "eagleid" in hkeys or "x-swift-savetime" in hkeys or ".alicdn." in cnames or ".kunlun" in cnames or ".cdngslb." in cnames or "tengine" in srv and asn in (45102, 37963):
        return "阿里云 CDN", True
    if "x-amz-cf-id" in hkeys or ".cloudfront.net" in cnames or "cloudfront" in via:
        return "AWS CloudFront", True
    if "x-vercel-id" in hkeys or ".vercel-dns.com" in cnames or ".vercel.app" in cnames:
        return "Vercel Edge", True
    if "x-nf-request-id" in hkeys or ".netlify." in cnames:
        return "Netlify Edge", True
    if "bunnycdn" in srv or ".b-cdn.net" in cnames or "cdn-pullzone" in hkeys:
        return "Bunny CDN", True
    if "fastly" in srv or ".fastly.net" in cnames or ("x-served-by" in hkeys and "cache-" in (headers.get("x-served-by") or "").lower()):
        return "Fastly CDN", True
    if ".akamai" in cnames or ".edgekey.net" in cnames or ".edgesuite.net" in cnames or "akamaighost" in srv:
        return "Akamai CDN", True
    if ".cdnhwc" in cnames or ".huaweicloud-dns." in cnames:
        return "华为云 CDN", True
    if ".bytedns." in cnames or ".volcgslb." in cnames or ".bytecdntp." in cnames:
        return "火山引擎 CDN", True
    if ".gcdn.co" in cnames or "gcore" in srv:
        return "Gcore CDN", True
    if "ddos-guard" in srv:
        return "DDoS-Guard", True

    # 2. ASN-based cloud/provider label
    if asn is not None:
        for aset, label, is_cdn in ASN_CLOUD_LABELS:
            if asn in aset:
                return label, is_cdn
    org = (dns_rec.get("asnOrg") or "").strip()
    if org:
        ol = org.lower()
        for kw, lbl, is_cdn in (
            ("cloudflare", "Cloudflare", True),
            ("alibaba", "阿里云", False),
            ("tencent", "腾讯云", False),
            ("amazon", "AWS", False),
            ("google", "Google Cloud", False),
            ("microsoft", "Azure", False),
            ("oracle", "Oracle Cloud", False),
            ("huawei", "华为云", False),
            ("digitalocean", "DigitalOcean", False),
            ("hetzner", "Hetzner", False),
            ("vultr", "Vultr", False),
            ("choopa", "Vultr", False),
            ("ovh", "OVHcloud", False),
            ("akamai", "Akamai", True),
            ("fastly", "Fastly", True),
            ("bunny", "Bunny CDN", True),
            ("dmit", "DMIT", False),
            ("it7", "搬瓦工/IT7", False),
            ("racknerd", "RackNerd", False),
            ("ucloud", "UCloud", False),
            ("zenlayer", "Zenlayer", False),
            ("bytedance", "火山引擎", False),
        ):
            if kw in ol:
                return lbl, is_cdn
        return org[:28], False
    return None, False


def parse_tls_issuer(cert: dict[str, Any] | None) -> tuple[str | None, str | None, int | None, list[str]]:
    if not cert:
        return None, None, None, []
    issuer_org = ""
    issuer_cn = ""
    for rdn in cert.get("issuer") or ():
        for k, v in rdn:
            if k == "organizationName":
                issuer_org = str(v)
            elif k == "commonName":
                issuer_cn = str(v)
    raw_iss = f"{issuer_org} {issuer_cn}".lower()
    friendly = issuer_org or issuer_cn or None
    for kw, lbl in (
        ("let's encrypt", "Let's Encrypt"),
        ("google trust", "Google Trust"),
        ("zerossl", "ZeroSSL"),
        ("cloudflare", "Cloudflare"),
        ("digicert", "DigiCert"),
        ("sectigo", "Sectigo"),
        ("globalsign", "GlobalSign"),
        ("amazon", "Amazon Trust"),
        ("geotrust", "GeoTrust"),
        ("trustasia", "TrustAsia"),
        ("buypass", "Buypass"),
        ("ssl.com", "SSL.com"),
        ("actalis", "Actalis"),
        ("entrust", "Entrust"),
        ("cfca", "CFCA"),
    ):
        if kw in raw_iss:
            friendly = lbl
            break
    if friendly and len(friendly) > 26:
        friendly = friendly[:26]

    exp_iso = None
    days_left = None
    na = cert.get("notAfter")
    if na:
        try:
            dt = datetime.strptime(na, "%b %d %H:%M:%S %Y %Z").replace(tzinfo=timezone.utc)
            exp_iso = dt.strftime("%Y-%m-%d")
            days_left = int((dt - datetime.now(timezone.utc)).days)
        except Exception:
            pass

    sans: list[str] = []
    for typ, val in cert.get("subjectAltName") or ():
        if typ == "DNS" and isinstance(val, str):
            v = val.strip().lower()
            if v and v not in sans:
                sans.append(v)
    return friendly, exp_iso, days_left, sans[:40]


# ------------------------------------------------------------------ HTTP/TLS keep-alive prober
_SSL_STRICT = ssl.create_default_context()
_SSL_STRICT.set_alpn_protocols(["http/1.1"])

_SSL_LOOSE = ssl.create_default_context()
_SSL_LOOSE.check_hostname = False
_SSL_LOOSE.verify_mode = ssl.CERT_NONE
_SSL_LOOSE.set_alpn_protocols(["http/1.1"])

_API_JSON_KEYS = (
    "error", "message", "msg", "detail", "type", "code", "models", "data",
    "api_key", "x-api-key", "unauthorized", "authentication", "invalid",
    "missing", "required", "token", "quota", "model",
)


def _is_real_api_json(status: int, headers: dict[str, str], body: bytes) -> bool:
    if status in (404, 405, 502, 503, 504, 520, 521, 522, 523, 524, 525, 526):
        return False
    if status not in (200, 400, 401, 402, 403, 422, 429):
        return False
    ct = (headers.get("content-type") or "").lower()
    txt = body.decode("utf-8", "ignore").strip()
    if not txt or txt.startswith("<!") or txt.startswith("<html"):
        return False
    if "json" not in ct and not (txt.startswith("{") or txt.startswith("[")):
        return False
    # Reject Cloudflare / WAF blocks disguised as non-API JSON or HTML
    if status == 403 and ("just a moment" in txt.lower() or "cloudflare" in txt.lower() and "error" not in txt.lower()):
        return False
    try:
        obj = json.loads(txt)
    except Exception:
        return False
    if isinstance(obj, dict):
        low = txt.lower()
        # Reject generic "not found" JSON responses (e.g. {"error":"not found"} or {"message":"Invalid URL"})
        if re.search(r'"(?:not found|404|invalid url|route not found|no route|cannot (?:post|get))"', low):
            return False
        if any(k in low for k in _API_JSON_KEYS):
            return True
    return False


async def _http_req(
    reader: asyncio.StreamReader,
    writer: asyncio.StreamWriter,
    host: str,
    method: str,
    path: str,
    body: bytes = b"",
    extra_headers: dict[str, str] | None = None,
    timeout: float = 4.5,
) -> tuple[int, dict[str, str], bytes]:
    hdrs = [
        f"{method} {path} HTTP/1.1",
        f"Host: {host}",
        "User-Agent: Mozilla/5.0 (compatible; RelayPriceInfra/1.0)",
        "Accept: application/json, */*;q=0.5",
        "Origin: https://relay-price-v2.pages.dev",
        "Connection: keep-alive",
    ]
    if body:
        hdrs.append("Content-Type: application/json")
        hdrs.append(f"Content-Length: {len(body)}")
    if extra_headers:
        for k, v in extra_headers.items():
            hdrs.append(f"{k}: {v}")
    raw = ("\r\n".join(hdrs) + "\r\n\r\n").encode("ascii", "ignore") + body
    writer.write(raw)
    await asyncio.wait_for(writer.drain(), timeout=timeout)

    status_line = await asyncio.wait_for(reader.readline(), timeout=timeout)
    if not status_line or not status_line.startswith(b"HTTP/"):
        return 0, {}, b""
    parts = status_line.decode("latin-1", "ignore").split()
    code = int(parts[1]) if len(parts) >= 2 and parts[1].isdigit() else 0

    rh: dict[str, str] = {}
    for _ in range(80):
        line = await asyncio.wait_for(reader.readline(), timeout=timeout)
        if not line or line in (b"\r\n", b"\n"):
            break
        s = line.decode("latin-1", "ignore").strip()
        if ":" in s:
            k, v = s.split(":", 1)
            kl = k.strip().lower()
            if kl in rh:
                rh[kl] = rh[kl] + ", " + v.strip()
            else:
                rh[kl] = v.strip()

    resp_body = b""
    if method == "HEAD" or code in (204, 304):
        return code, rh, b""
    te = (rh.get("transfer-encoding") or "").lower()
    if "chunked" in te:
        buf = bytearray()
        while len(buf) < 16384:
            sz_line = await asyncio.wait_for(reader.readline(), timeout=timeout)
            if not sz_line:
                break
            sz_hex = sz_line.strip().split(b";", 1)[0]
            try:
                sz = int(sz_hex, 16)
            except ValueError:
                break
            if sz == 0:
                await asyncio.wait_for(reader.readline(), timeout=timeout)
                break
            chunk = await asyncio.wait_for(reader.readexactly(min(sz, 32768)), timeout=timeout)
            buf.extend(chunk[:max(0, 16384 - len(buf))])
            if sz > 32768:
                # Don't waste bandwidth reading huge chunks; caller will close conn
                return code, rh, bytes(buf)
            await asyncio.wait_for(reader.readexactly(2), timeout=timeout)
        resp_body = bytes(buf)
    elif "content-length" in rh:
        try:
            cl = int(rh["content-length"].split(",")[0].strip())
        except ValueError:
            cl = 0
        if 0 < cl <= 32768:
            resp_body = await asyncio.wait_for(reader.readexactly(cl), timeout=timeout)
        elif cl > 32768:
            resp_body = await asyncio.wait_for(reader.read(8192), timeout=timeout)
            rh["_dirty"] = "1"
    return code, rh, resp_body


async def _open_tls_conn(
    host: str,
    ip: str | None,
    proxy_host: str | None,
    proxy_port: int | None,
    timeout: float = 5.5,
) -> tuple[asyncio.StreamReader, asyncio.StreamWriter, dict[str, Any] | None, bool]:
    """Open TLS connection (direct first, proxy CONNECT fallback). Returns (r, w, cert_dict, tls_valid)."""
    # Try direct first if we have IP
    for use_proxy in (False, True) if proxy_host else (False,):
        for strict in (True, False):
            ctx = _SSL_STRICT if strict else _SSL_LOOSE
            writer = None
            try:
                if not use_proxy:
                    target = ip or host
                    r, w = await asyncio.wait_for(
                        asyncio.open_connection(target, 443, ssl=ctx, server_hostname=host),
                        timeout=timeout,
                    )
                else:
                    r, w = await asyncio.wait_for(
                        asyncio.open_connection(proxy_host, proxy_port),  # type: ignore[arg-type]
                        timeout=timeout,
                    )
                    writer = w
                    w.write(f"CONNECT {host}:443 HTTP/1.1\r\nHost: {host}:443\r\n\r\n".encode("ascii"))
                    await asyncio.wait_for(w.drain(), timeout=timeout)
                    resp = await asyncio.wait_for(r.readline(), timeout=timeout)
                    if b" 200 " not in resp:
                        w.close()
                        continue
                    while True:
                        ln = await asyncio.wait_for(r.readline(), timeout=timeout)
                        if not ln or ln in (b"\r\n", b"\n"):
                            break
                    await asyncio.wait_for(w.start_tls(ctx, server_hostname=host), timeout=timeout)
                ssl_obj = w.get_extra_info("ssl_object")
                cert = ssl_obj.getpeercert() if ssl_obj and strict else None
                return r, w, cert, strict
            except ssl.SSLCertVerificationError:
                if writer:
                    try:
                        writer.close()
                    except Exception:
                        pass
                if strict:
                    continue  # retry loose on same path
            except Exception:
                if writer:
                    try:
                        writer.close()
                    except Exception:
                        pass
                break  # try proxy if direct failed
    raise ConnectionError("tls_connect_failed")


async def probe_one_station(
    domain: str,
    dns_rec: dict[str, Any],
    proxy_host: str | None,
    proxy_port: int | None,
    *,
    full_proto: bool = True,
) -> dict[str, Any]:
    rec: dict[str, Any] = {
        "ip": dns_rec.get("ip"),
        "asn": dns_rec.get("asn"),
        "asnOrg": dns_rec.get("asnOrg"),
        "country": dns_rec.get("country"),
    }
    headers_merged: dict[str, str] = {}
    tls_issuer = None
    tls_exp = None
    tls_days = None
    tls_sans: list[str] = []
    tls_valid: bool | None = None
    h3 = False
    cors = False
    proto_responses = False
    proto_anthropic = False
    proto_gemini = False
    server_hdr = None

    r = w = None
    try:
        r, w, cert, is_valid = await _open_tls_conn(domain, dns_rec.get("ip"), proxy_host, proxy_port, timeout=5.5)
        tls_valid = is_valid
        if cert:
            tls_issuer, tls_exp, tls_days, tls_sans = parse_tls_issuer(cert)

        async def _ensure_open() -> tuple[asyncio.StreamReader, asyncio.StreamWriter]:
            nonlocal r, w
            if r is None or w is None or w.is_closing() or r.at_eof():
                r, w, _, _ = await _open_tls_conn(domain, dns_rec.get("ip"), proxy_host, proxy_port, timeout=4.5)
            return r, w

        # 1. HEAD / (headers, server, CDN, H3, CORS)
        code, rh, _ = await _http_req(r, w, domain, "HEAD", "/", timeout=4.0)
        headers_merged.update(rh)
        if (rh.get("alt-svc") or "").lower().find("h3") >= 0:
            h3 = True
        acao = (rh.get("access-control-allow-origin") or "").strip()
        if acao in ("*", "https://relay-price-v2.pages.dev"):
            cors = True
        server_hdr = (rh.get("server") or "").strip()[:40] or None
        if rh.get("connection", "").lower() == "close" or rh.get("_dirty"):
            try:
                w.close()
            except Exception:
                pass
            r = w = None

        if full_proto:
            # 2. POST /v1/responses (Codex / OpenAI Responses API)
            try:
                r, w = await _ensure_open()
                c2, rh2, b2 = await _http_req(r, w, domain, "POST", "/v1/responses", b"{}", timeout=4.0)
                headers_merged.update(rh2)
                if (rh2.get("alt-svc") or "").lower().find("h3") >= 0:
                    h3 = True
                if (rh2.get("access-control-allow-origin") or "").strip() in ("*", "https://relay-price-v2.pages.dev"):
                    cors = True
                if _is_real_api_json(c2, rh2, b2):
                    proto_responses = True
                if rh2.get("connection", "").lower() == "close" or rh2.get("_dirty"):
                    w.close(); r = w = None
            except Exception:
                if w:
                    try: w.close()
                    except Exception: pass
                r = w = None

            # 3. POST /v1/messages (Anthropic Claude Code native)
            try:
                r, w = await _ensure_open()
                c3, rh3, b3 = await _http_req(
                    r, w, domain, "POST", "/v1/messages", b"{}",
                    extra_headers={"anthropic-version": "2023-06-01"},
                    timeout=4.0,
                )
                if (rh3.get("access-control-allow-origin") or "").strip() in ("*", "https://relay-price-v2.pages.dev"):
                    cors = True
                if _is_real_api_json(c3, rh3, b3):
                    proto_anthropic = True
                if rh3.get("connection", "").lower() == "close" or rh3.get("_dirty"):
                    w.close(); r = w = None
            except Exception:
                if w:
                    try: w.close()
                    except Exception: pass
                r = w = None

            # 4. GET /v1beta/models (Gemini native)
            try:
                r, w = await _ensure_open()
                c4, rh4, b4 = await _http_req(r, w, domain, "GET", "/v1beta/models", timeout=4.0)
                if _is_real_api_json(c4, rh4, b4):
                    proto_gemini = True
            except Exception:
                pass
    except Exception:
        pass
    finally:
        if w:
            try:
                w.close()
            except Exception:
                pass

    cdn, is_cdn = detect_cdn_and_cloud(dns_rec, headers_merged)
    rec["cdn"] = cdn
    rec["isCdn"] = is_cdn
    if rec.get("country"):
        rec["countryLabel"] = COUNTRY_LABELS.get(rec["country"], rec["country"])
    if server_hdr:
        rec["server"] = server_hdr
    if tls_issuer:
        rec["tlsIssuer"] = tls_issuer
    if tls_exp:
        rec["tlsExp"] = tls_exp
    if tls_days is not None:
        rec["tlsDays"] = tls_days
    if tls_valid is not None:
        rec["tlsValid"] = tls_valid
    if tls_sans:
        rec["tlsSanCount"] = len(tls_sans)
        # Keep only non-wildcard distinct root SANs for cluster discovery
        rec["_sans"] = tls_sans
    rec["h3"] = h3
    rec["cors"] = cors
    if full_proto:
        rec["protocols"] = {
            "responses": proto_responses,
            "anthropic": proto_anthropic,
            "gemini": proto_gemini,
        }
    return rec


# ------------------------------------------------------------------ Multi-dimensional Owner Cluster v2
def build_owner_clusters_v2(
    infra_map: dict[str, dict[str, Any]],
    contacts_map: dict[str, Any],
    deep_map: dict[str, Any],
) -> dict[str, Any]:
    parent: dict[str, str] = {}
    edge_signals: dict[tuple[str, str], set[str]] = defaultdict(set)

    def find(x: str) -> str:
        while parent.get(x, x) != x:
            parent[x] = parent.get(parent[x], parent[x])
            x = parent[x]
        return x

    def union(a: str, b: str, sig: str) -> None:
        if a == b:
            return
        ra, rb = find(a), find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb
        key = (a, b) if a < b else (b, a)
        edge_signals[key].add(sig)

    all_domains = sorted(infra_map.keys())
    root_of = {d: (psl.registrable_root(d) or d).lower() for d in all_domains}

    # Signal 1: Shared Dedicated (Non-CDN) Origin IP across distinct root domains (2 <= roots <= 20)
    ip_to_doms: dict[str, list[str]] = defaultdict(list)
    for d, r in infra_map.items():
        ip = r.get("ip")
        asn = r.get("asn")
        if not ip or r.get("isCdn") or (asn in ALWAYS_CDN_ASNS):
            continue
        ip_to_doms[ip].append(d)
    for ip, doms in ip_to_doms.items():
        roots = {root_of[d] for d in doms}
        if 2 <= len(roots) <= 20:
            base = doms[0]
            for other in doms[1:]:
                if root_of[other] != root_of[base]:
                    union(base, other, "共享源站IP")

    # Signal 2: Shared Multi-Root TLS Certificate SAN (2 <= roots <= 15, non-CDN)
    san_sig_to_doms: dict[tuple[str, ...], list[str]] = defaultdict(list)
    for d, r in infra_map.items():
        if r.get("isCdn"):
            continue
        sans = r.get("_sans") or []
        san_roots = sorted({psl.registrable_root(s.lstrip("*.")) or s.lstrip("*.") for s in sans if "." in s})
        if 2 <= len(san_roots) <= 15:
            san_sig_to_doms[tuple(san_roots)].append(d)
    for _sr, doms in san_sig_to_doms.items():
        roots = {root_of[d] for d in doms}
        if 2 <= len(roots) <= 15:
            base = doms[0]
            for other in doms[1:]:
                if root_of[other] != root_of[base]:
                    union(base, other, "共享TLS证书")

    # Signal 3: Shared Telegram / QQ Group
    tg_to_doms: dict[str, list[str]] = defaultdict(list)
    qq_to_doms: dict[str, list[str]] = defaultdict(list)
    for d in all_domains:
        ct = contacts_map.get(d) if isinstance(contacts_map.get(d), dict) else {}
        dp = deep_map.get(d) if isinstance(deep_map.get(d), dict) else {}
        tgs = list(ct.get("telegram") or []) + list(dp.get("telegram") or [])
        for t in tgs:
            handle = re.sub(r"^https?://(?:t\.me|telegram\.me)/", "", str(t).strip().lower()).strip("/@")
            if handle and len(handle) >= 4 and handle not in GENERIC_TG_BLOCKLIST and not handle.startswith("+"):
                tg_to_doms[handle].append(d)
        qqs = list(ct.get("qq_groups") or []) + list(dp.get("qq_groups") or [])
        for q in qqs:
            qn = re.sub(r"\D+", "", str(q))
            if 6 <= len(qn) <= 12:
                qq_to_doms[qn].append(d)

    for _h, doms in tg_to_doms.items():
        uniq = sorted(set(doms))
        roots = {root_of[d] for d in uniq}
        if 2 <= len(roots) <= 30:
            for other in uniq[1:]:
                if root_of[other] != root_of[uniq[0]]:
                    union(uniq[0], other, "共享TG社群")

    for _q, doms in qq_to_doms.items():
        uniq = sorted(set(doms))
        roots = {root_of[d] for d in uniq}
        if 2 <= len(roots) <= 30:
            for other in uniq[1:]:
                if root_of[other] != root_of[uniq[0]]:
                    union(uniq[0], other, "共享QQ群")

    # Signal 4: Existing verified data/ops/owner-clusters.csv
    oc_path = DATA / "ops" / "owner-clusters.csv"
    if oc_path.exists():
        import csv
        with oc_path.open("r", encoding="utf-8-sig", errors="replace") as fh:
            for row in csv.DictReader(fh):
                doms_c = [x.strip().lower() for x in str(row.get("domains") or "").split(";") if x.strip() in infra_map]
                if len(doms_c) >= 2:
                    for other in doms_c[1:]:
                        union(doms_c[0], other, "历史同源核验")

    # Assemble components
    comp_doms: dict[str, list[str]] = defaultdict(list)
    for d in all_domains:
        if d in parent or any(d == a or d == b for a, b in edge_signals):
            comp_doms[find(d)].append(d)

    comp_sigs: dict[str, set[str]] = defaultdict(set)
    for (a, b), sigs in edge_signals.items():
        comp_sigs[find(a)].update(sigs)

    clusters_out: list[dict[str, Any]] = []
    by_domain: dict[str, dict[str, Any]] = {}
    cid_idx = 0
    for rep, doms in sorted(comp_doms.items(), key=lambda kv: (-len(kv[1]), kv[0])):
        uniq = sorted(set(doms))
        roots = {root_of[d] for d in uniq}
        if len(roots) < 2:
            continue
        cid_idx += 1
        cid = f"CL2-{cid_idx:04d}"
        sigs = sorted(comp_sigs.get(rep) or [])
        clusters_out.append({
            "id": cid,
            "size": len(uniq),
            "rootCount": len(roots),
            "signals": sigs,
            "domains": uniq,
        })
        for d in uniq:
            peers = [x for x in uniq if x != d and root_of[x] != root_of[d]][:5]
            by_domain[d] = {
                "clusterId": cid,
                "clusterSize": len(uniq),
                "clusterSignals": sigs,
                "clusterPeers": peers,
            }

    return {
        "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
        "cluster_count": len(clusters_out),
        "station_count": len(by_domain),
        "clusters": clusters_out,
        "by_domain": by_domain,
    }


def _load_target_domains() -> tuple[list[str], set[str]]:
    """Return ordered list of domains (active priced stations first, then gateways) and active set."""
    active_set: set[str] = set()
    raw_dir = DATA / "raw"
    if raw_dir.exists():
        for f in raw_dir.glob("*.json.gz"):
            active_set.add(f.name[:-8].lower())
    all_doms: list[str] = []
    seen: set[str] = set()
    for d in sorted(active_set):
        seen.add(d)
        all_doms.append(d)
    seeds_path = ROOT / "seeds.txt"
    if seeds_path.exists():
        for line in seeds_path.read_text(encoding="utf-8", errors="ignore").splitlines():
            s = line.strip().lower()
            if not s or s.startswith("#"):
                continue
            s = re.sub(r"^https?://", "", s).split("/", 1)[0].split(":", 1)[0]
            if "." in s and s not in seen:
                seen.add(s)
                all_doms.append(s)
    return all_doms, active_set


async def run_async(args: argparse.Namespace) -> None:
    all_doms, active_set = _load_target_domains()
    if args.limit > 0:
        all_doms = all_doms[:args.limit]
    print(f"[infra] Target domains: {len(all_doms)} (active={len(active_set)})", flush=True)

    # Load existing cache for resume
    existing: dict[str, dict[str, Any]] = {}
    if OUT_INFRA.exists() and not args.force:
        try:
            doc = json.loads(OUT_INFRA.read_text(encoding="utf-8"))
            if isinstance(doc.get("stations"), dict):
                existing = doc["stations"]
        except Exception:
            pass

    # Parse proxy first (used by both encrypted DoH and TLS prober)
    proxy_host = None
    proxy_port = None
    if args.proxy:
        m = re.match(r"^https?://([^:]+):(\d+)", args.proxy.strip())
        if m:
            proxy_host, proxy_port = m.group(1), int(m.group(2))

    if args.refresh_dns_only:
        target_list = all_doms
        dns_map = await resolve_dns_and_asn_doh(target_list, proxy_host, proxy_port, workers=80)
        for d in target_list:
            rec = existing.setdefault(d, {})
            dr = dns_map.get(d, {})
            rec["ip"] = dr.get("ip")
            rec["asn"] = dr.get("asn")
            rec["asnOrg"] = dr.get("asnOrg")
            rec["country"] = dr.get("country")
            if dr.get("country"):
                rec["countryLabel"] = COUNTRY_LABELS.get(dr["country"], dr["country"])
            else:
                rec.pop("countryLabel", None)
            hdrs_hint = {}
            if rec.get("server"):
                hdrs_hint["server"] = str(rec["server"]).lower()
            cdn, is_cdn = detect_cdn_and_cloud(dr, hdrs_hint)
            rec["cdn"] = cdn
            rec["isCdn"] = is_cdn
        todo = []
    else:
        todo = [d for d in all_doms if d not in existing or (args.upgrade_active and d in active_set and "protocols" not in existing[d])]
        print(f"[infra] Already cached: {len(existing)}, todo: {len(todo)}", flush=True)
        # Stage 1: Encrypted DoH DNS + Cymru ASN (immune to UDP port-53 poisoning!)
        dns_map = await resolve_dns_and_asn_doh(todo, proxy_host, proxy_port, workers=80) if todo else {}

    # Stage 2: Async TLS + HTTP/3 + CORS + API Protocol Matrix
    sem = asyncio.Semaphore(args.concurrency)
    done_cnt = 0
    t0 = time.perf_counter()

    def _save_snapshot() -> None:
        clean_stations = {}
        for d, r in existing.items():
            # Strip private _sans only when writing final compact JSON? Wait: keep compact count, drop _sans after clusters
            clean_stations[d] = {k: v for k, v in r.items() if k != "_sans" and v is not None}
        payload = {
            "generated_at": datetime.now(timezone.utc).strftime("%Y-%m-%dT%H:%M:%SZ"),
            "total": len(clean_stations),
            "stations": clean_stations,
        }
        tmp = OUT_INFRA.with_suffix(".json.tmp")
        tmp.write_text(json.dumps(payload, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
        tmp.replace(OUT_INFRA)

    async def _worker(d: str) -> None:
        nonlocal done_cnt
        dns_rec = dns_map.get(d, {})
        # Full 4-endpoint protocol probe for active stations and first 12k gateways; fast HEAD+TLS for tail if requested
        full_p = (d in active_set) or (not args.active_proto_only)
        async with sem:
            res = await probe_one_station(d, dns_rec, proxy_host, proxy_port, full_proto=full_p)
        existing[d] = res
        done_cnt += 1
        if done_cnt % 1500 == 0:
            elapsed = time.perf_counter() - t0
            rate = done_cnt / max(elapsed, 0.1)
            print(f"[infra] {done_cnt}/{len(todo)} ({rate:.1f}/s) ...", flush=True)
            _save_snapshot()

    if todo:
        await asyncio.gather(*(_worker(d) for d in todo))

    # Stage 3: Build multi-dimensional owner clusters BEFORE stripping _sans
    contacts_doc = {}
    cp = DATA / "station-contacts.json"
    if cp.exists():
        try:
            cd = json.loads(cp.read_text(encoding="utf-8"))
            contacts_doc = cd.get("stations") if isinstance(cd.get("stations"), dict) else cd
        except Exception:
            pass
    deep_doc = {}
    dp = DATA / "deep-enrichment.json"
    if dp.exists():
        try:
            dd = json.loads(dp.read_text(encoding="utf-8"))
            deep_doc = dd.get("stations") if isinstance(dd.get("stations"), dict) else dd
        except Exception:
            pass

    clusters_v2 = build_owner_clusters_v2(existing, contacts_doc, deep_doc)
    OUT_CLUSTERS.write_text(json.dumps(clusters_v2, ensure_ascii=False, separators=(",", ":")), encoding="utf-8")
    _save_snapshot()

    # Summary stats
    st_vals = list(existing.values())
    n_ip = sum(1 for r in st_vals if r.get("ip"))
    n_asn = sum(1 for r in st_vals if r.get("asn"))
    n_cdn = sum(1 for r in st_vals if r.get("cdn"))
    n_tls = sum(1 for r in st_vals if r.get("tlsIssuer"))
    n_h3 = sum(1 for r in st_vals if r.get("h3"))
    n_cors = sum(1 for r in st_vals if r.get("cors"))
    n_resp = sum(1 for r in st_vals if (r.get("protocols") or {}).get("responses"))
    n_anth = sum(1 for r in st_vals if (r.get("protocols") or {}).get("anthropic"))
    n_gem = sum(1 for r in st_vals if (r.get("protocols") or {}).get("gemini"))
    print(
        f"[infra DONE] total={len(st_vals)} ip={n_ip} asn={n_asn} cdn/cloud={n_cdn} tls={n_tls} "
        f"h3={n_h3} cors={n_cors} responses={n_resp} anthropic={n_anth} gemini={n_gem} "
        f"clusters_v2={clusters_v2['cluster_count']} ({clusters_v2['station_count']} stations)",
        flush=True,
    )


def main() -> None:
    ap = argparse.ArgumentParser()
    ap.add_argument("--concurrency", type=int, default=180)
    ap.add_argument("--proxy", type=str, default="http://127.0.0.1:7890")
    ap.add_argument("--limit", type=int, default=0)
    ap.add_argument("--force", action="store_true")
    ap.add_argument("--upgrade-active", action="store_true")
    ap.add_argument("--active-proto-only", action="store_true")
    ap.add_argument("--refresh-dns-only", action="store_true", help="Re-resolve all DNS/ASN/CDN/Clusters via encrypted DoH without re-probing TLS/HTTP")
    args = ap.parse_args()
    if sys.platform == "win32":
        asyncio.set_event_loop_policy(asyncio.WindowsProactorEventLoopPolicy())
    asyncio.run(run_async(args))


if __name__ == "__main__":
    main()
