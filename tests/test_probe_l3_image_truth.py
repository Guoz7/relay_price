"""Offline unit tests for tools/probe_l3_image_truth.py.

100% offline mocked HTTP transport, mocked DNS resolver & temp SQLite DB — zero live network calls.
Run with:
  py -3.12 -m unittest tests.test_probe_l3_image_truth -v
"""
from __future__ import annotations

import base64
from datetime import datetime, timezone
import gzip
import json
from pathlib import Path
import socket
import sqlite3
import struct
import sys
import tempfile
import unittest
from typing import Any

ROOT = Path(__file__).resolve().parent.parent
TOOLS = ROOT / "tools"
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import probe_l3_image_truth as IMG  # noqa: E402


FIXED_NOW = lambda: datetime(2026, 12, 20, 20, 30, 0, tzinfo=timezone.utc)


# ---------------------------------------------------------------------------
# Minimal synthetic binary image header builders (PNG / JPEG / WebP / GIF)
# ---------------------------------------------------------------------------

def _make_png(width: int, height: int) -> bytes:
    ihdr_data = struct.pack(">IIBBBBB", width, height, 8, 2, 0, 0, 0)
    return b"\x89PNG\r\n\x1a\n" + struct.pack(">I", 13) + b"IHDR" + ihdr_data + b"\x00\x00\x00\x00"


def _make_jpeg(width: int, height: int, sof_marker: int = 0xC0, with_exif_thumb: bool = False) -> bytes:
    parts = [b"\xff\xd8"]  # SOI
    if with_exif_thumb:
        # APP1 payload containing a fake embedded 160x120 thumbnail SOF0 that parser MUST skip!
        fake_thumb = b"Exif\x00\x00\xff\xc0" + struct.pack(">HBHHB", 11, 8, 120, 160, 3) + b"\x00" * 16
        parts.append(b"\xff\xe1" + struct.pack(">H", len(fake_thumb) + 2) + fake_thumb)
    # Minimal APP0 JFIF segment
    jfif = b"JFIF\x00\x01\x01\x00\x00\x01\x00\x01\x00\x00"
    parts.append(b"\xff\xe0" + struct.pack(">H", len(jfif) + 2) + jfif)
    # SOF segment (height first, then width!)
    sof_body = struct.pack(">BHHB", 8, height, width, 3) + b"\x01\x11\x00\x02\x11\x01\x03\x11\x01"
    parts.append(bytes([0xFF, sof_marker]) + struct.pack(">H", len(sof_body) + 2) + sof_body)
    parts.append(b"\xff\xda\x00\x08\x01\x01\x00\x00\x3f\x00\x00\xff\xd9")
    return b"".join(parts)


def _make_webp_vp8(width: int, height: int) -> bytes:
    # 3-byte keyframe tag (bit 0 = 0), 3-byte start code 9d 01 2a, 16-bit LE w, 16-bit LE h
    payload = b"\x00\x00\x00\x9d\x01\x2a" + struct.pack("<HH", width & 0x3FFF, height & 0x3FFF) + b"\x00" * 4
    chunk = b"VP8 " + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


def _make_webp_vp8l(width: int, height: int) -> bytes:
    bits = ((width - 1) & 0x3FFF) | (((height - 1) & 0x3FFF) << 14)
    payload = b"\x2f" + struct.pack("<I", bits) + b"\x00" * 4
    chunk = b"VP8L" + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


def _make_webp_vp8x(width: int, height: int) -> bytes:
    w_m1 = width - 1
    h_m1 = height - 1
    payload = (
        b"\x10\x00\x00\x00"
        + bytes([w_m1 & 0xFF, (w_m1 >> 8) & 0xFF, (w_m1 >> 16) & 0xFF])
        + bytes([h_m1 & 0xFF, (h_m1 >> 8) & 0xFF, (h_m1 >> 16) & 0xFF])
    )
    chunk = b"VP8X" + struct.pack("<I", len(payload)) + payload
    return b"RIFF" + struct.pack("<I", 4 + len(chunk)) + b"WEBP" + chunk


def _make_gif(width: int, height: int, version: bytes = b"GIF89a") -> bytes:
    return version + struct.pack("<HHBBB", width, height, 0x80, 0, 0)


def _fake_resolver(mapping: dict[str, list[str]]):
    def _resolve(host: str, port: int, type: int = 0):
        ips = mapping.get(host.lower())
        if ips is None:
            raise socket.gaierror("mock dns nxdomain")
        out = []
        for ip in ips:
            fam = socket.AF_INET6 if ":" in ip else socket.AF_INET
            sockaddr = (ip, port, 0, 0) if fam == socket.AF_INET6 else (ip, port)
            out.append((fam, socket.SOCK_STREAM, 6, "", sockaddr))
        return out

    return _resolve


class ScriptedImageTransport:
    """In-memory mock transport implementing post_image_generation + SSRF-checked fetch_image_head."""

    def __init__(
        self,
        gen_res: IMG.GenTransportResult,
        url_bytes: dict[str, bytes] | None = None,
        dns_map: dict[str, list[str]] | None = None,
    ) -> None:
        self._gen_res = gen_res
        self._url_bytes = url_bytes or {}
        self._resolver = _fake_resolver(dns_map or {})
        self.gen_calls: list[dict[str, Any]] = []
        self.url_calls: list[str] = []

    def post_image_generation(
        self,
        url: str,
        api_key: str,
        payload: dict[str, Any],
        timeout: float,
    ) -> IMG.GenTransportResult:
        assert payload.get("n") == 1
        assert payload.get("size") == "1024x1024"
        self.gen_calls.append({"url": url, "api_key": api_key, "payload": payload, "timeout": timeout})
        return self._gen_res

    def fetch_image_head(
        self,
        url: str,
        timeout: float,
        max_bytes: int = IMG.MAX_IMAGE_BYTES,
    ) -> IMG.ImageFetchResult:
        self.url_calls.append(url)
        try:
            safe_url = IMG.validate_public_https_url(url, resolver=self._resolver)
        except IMG.SSRFBlockedError:
            return IMG.ImageFetchResult(ok=False, status_code=0, error_kind="ssrf_blocked")
        data = self._url_bytes.get(safe_url)
        if data is None:
            return IMG.ImageFetchResult(ok=False, status_code=404, error_kind="img_http_404")
        return IMG.ImageFetchResult(ok=True, status_code=200, data=data[: min(max_bytes, IMG.MAX_IMAGE_BYTES)])


def _cand(**overrides: Any) -> dict[str, Any]:
    base: dict[str, Any] = {
        "domain": "relay.example.com",
        "origin": "https://relay.example.com",
        "api_key": "sk-test-secret-img-99887766",
        "model": "flux-schnell",
        "balance": 1.0,
        "rank": 1,
    }
    base.update(overrides)
    return base


# ---------------------------------------------------------------------------
# Unit Tests
# ---------------------------------------------------------------------------

class ImageDimensionParserTests(unittest.TestCase):
    def test_png_dimensions(self) -> None:
        self.assertEqual(IMG.detect_image_dimensions(_make_png(1024, 1024)), (1024, 1024))
        self.assertEqual(IMG.detect_image_dimensions(_make_png(512, 768)), (512, 768))
        self.assertEqual(IMG.detect_image_dimensions(_make_png(2048, 2048)), (2048, 2048))
        # Truncated before byte 24 -> None
        self.assertIsNone(IMG.detect_image_dimensions(_make_png(1024, 1024)[:20]))

    def test_jpeg_sof0_sof1_sof2_and_exif_thumbnail_skip(self) -> None:
        self.assertEqual(IMG.detect_image_dimensions(_make_jpeg(1024, 1024, 0xC0)), (1024, 1024))
        self.assertEqual(IMG.detect_image_dimensions(_make_jpeg(768, 512, 0xC1)), (768, 512))
        self.assertEqual(IMG.detect_image_dimensions(_make_jpeg(1536, 1024, 0xC2)), (1536, 1024))
        # Embedded 160x120 EXIF thumbnail must be skipped; real 1024x1024 SOF0 returned
        self.assertEqual(
            IMG.detect_image_dimensions(_make_jpeg(1024, 1024, 0xC0, with_exif_thumb=True)),
            (1024, 1024),
        )

    def test_webp_vp8_vp8l_vp8x(self) -> None:
        self.assertEqual(IMG.detect_image_dimensions(_make_webp_vp8(1024, 1024)), (1024, 1024))
        self.assertEqual(IMG.detect_image_dimensions(_make_webp_vp8l(768, 768)), (768, 768))
        self.assertEqual(IMG.detect_image_dimensions(_make_webp_vp8x(2048, 1536)), (2048, 1536))

    def test_gif_87a_and_89a(self) -> None:
        self.assertEqual(IMG.detect_image_dimensions(_make_gif(512, 512, b"GIF87a")), (512, 512))
        self.assertEqual(IMG.detect_image_dimensions(_make_gif(1024, 1024, b"GIF89a")), (1024, 1024))

    def test_garbage_and_empty_return_none(self) -> None:
        self.assertIsNone(IMG.detect_image_dimensions(b""))
        self.assertIsNone(IMG.detect_image_dimensions(b"<html>not an image</html>"))
        self.assertIsNone(IMG.detect_image_dimensions(b"\x89PNG\r\n\x1a\n" + b"\x00" * 30))

    def test_resolution_classification(self) -> None:
        self.assertEqual(IMG.classify_resolution(1024, 1024), "exact1024")
        self.assertEqual(IMG.classify_resolution(512, 512), "downscaled")
        self.assertEqual(IMG.classify_resolution(768, 768), "downscaled")
        self.assertEqual(IMG.classify_resolution(1024, 768), "downscaled")
        self.assertEqual(IMG.classify_resolution(2048, 2048), "higherRes")
        self.assertEqual(IMG.classify_resolution(1536, 1024), "higherRes")


class SSRFGuardTests(unittest.TestCase):
    def test_public_https_url_allowed(self) -> None:
        resolver = _fake_resolver({"cdn.public-images.example": ["93.184.216.34"]})
        url = "https://cdn.public-images.example/out/cube.png"
        self.assertEqual(IMG.validate_public_https_url(url, resolver=resolver), url)

    def test_non_https_and_private_ip_urls_blocked(self) -> None:
        resolver = _fake_resolver(
            {
                "priv10.example": ["10.0.0.5"],
                "priv172.example": ["172.16.4.8"],
                "priv192.example": ["192.168.1.1"],
                "meta.example": ["169.254.169.254"],
                "cgnat.example": ["100.64.0.10"],
                "v6local.example": ["::1"],
                "v6mapped.example": ["::ffff:127.0.0.1"],
                "mixed.example": ["93.184.216.34", "10.0.0.1"],
            }
        )
        blocked_urls = [
            "http://cdn.public-images.example/a.png",
            "file:///etc/passwd",
            "ftp://cdn.public-images.example/a.png",
            "https://127.0.0.1/img.png",
            "https://10.0.0.1/img.png",
            "https://169.254.169.254/latest/meta-data/",
            "https://192.168.1.10/img.png",
            "https://172.16.0.1/img.png",
            "https://[::1]/img.png",
            "https://[fc00::1]/img.png",
            "https://[fe80::1]/img.png",
            "https://localhost/img.png",
            "https://printer.local/img.png",
            "https://service.internal/img.png",
            "https://user:pass@cdn.public-images.example/img.png",
            "https://cdn.public-images.example:8443/img.png",
            "https://priv10.example/img.png",
            "https://priv172.example/img.png",
            "https://priv192.example/img.png",
            "https://meta.example/img.png",
            "https://cgnat.example/img.png",
            "https://v6local.example/img.png",
            "https://v6mapped.example/img.png",
            "https://mixed.example/img.png",
            "https://nxdomain.example/img.png",
        ]
        for bad_url in blocked_urls:
            with self.subTest(url=bad_url):
                with self.assertRaises(IMG.SSRFBlockedError):
                    IMG.validate_public_https_url(bad_url, resolver=resolver)


class ProbeImagePathTests(unittest.TestCase):
    def test_b64_json_path_exact_1024_png(self) -> None:
        png_bytes = _make_png(1024, 1024)
        body = json.dumps({"created": 1700000000, "data": [{"b64_json": base64.b64encode(png_bytes).decode("ascii")}]})
        tr = ScriptedImageTransport(
            IMG.GenTransportResult(
                status_code=200,
                content_type="application/json",
                body_bytes=body.encode("utf-8"),
                t0=10.0,
                end_t=16.42,
            )
        )
        res = IMG.probe_station(_cand(), tr, timeout=30.0, now_fn=FIXED_NOW)
        self.assertTrue(res["retained"])
        self.assertEqual(len(tr.gen_calls), 1)
        self.assertEqual(len(tr.url_calls), 0)
        rec = res["record"]
        self.assertEqual(rec["probedAt"], "2026-12-20T20:30:00Z")
        self.assertEqual(rec["imageModel"], "flux-schnell")
        self.assertEqual(rec["requestedPx"], "1024x1024")
        self.assertEqual(rec["imageActualPx"], "1024x1024")
        self.assertEqual(rec["imageLatencyMs"], 6420)

    def test_url_path_downscaled_jpeg_via_public_https(self) -> None:
        img_url = "https://cdn.example-storage.org/signed/image.jpg?X-Amz-Signature=superlongsig1234567890"
        jpeg_bytes = _make_jpeg(512, 512, 0xC2)
        body = json.dumps({"created": 1700000000, "data": [{"url": img_url}]})
        tr = ScriptedImageTransport(
            IMG.GenTransportResult(
                status_code=200,
                content_type="application/json",
                body_bytes=body.encode("utf-8"),
                t0=20.0,
                end_t=23.25,
            ),
            url_bytes={img_url: jpeg_bytes},
            dns_map={"cdn.example-storage.org": ["104.20.23.154"]},
        )
        res = IMG.probe_station(_cand(model="gpt-image-2"), tr, timeout=30.0, now_fn=FIXED_NOW)
        self.assertTrue(res["retained"])
        self.assertEqual(tr.url_calls, [img_url])
        rec = res["record"]
        self.assertEqual(rec["imageActualPx"], "512x512")
        self.assertEqual(rec["imageLatencyMs"], 3250)
        # Signed URL must NEVER appear in the sanitized record
        self.assertNotIn("X-Amz-Signature", json.dumps(rec))

    def test_url_path_blocks_private_ssrf_target(self) -> None:
        ssrf_url = "https://169.254.169.254/latest/meta-data/iam"
        body = json.dumps({"data": [{"url": ssrf_url}]})
        tr = ScriptedImageTransport(
            IMG.GenTransportResult(
                status_code=200,
                content_type="application/json",
                body_bytes=body.encode("utf-8"),
                t0=1.0,
                end_t=2.0,
            ),
            url_bytes={ssrf_url: _make_png(1024, 1024)},
        )
        res = IMG.probe_station(_cand(), tr, timeout=30.0, now_fn=FIXED_NOW)
        self.assertFalse(res["retained"])
        self.assertEqual(res["reason"], "ssrf_blocked")

    def test_truncated_huge_b64_json_still_parses_dimensions(self) -> None:
        # Simulate an 8MB-truncated higherRes 2048x2048 PNG b64_json response without closing brace
        big_png_head = _make_png(2048, 2048) + b"\x00" * 512
        b64_chunk = base64.b64encode(big_png_head).decode("ascii")
        truncated_json = ('{"created":1,"data":[{"b64_json":"' + b64_chunk).encode("utf-8")
        tr = ScriptedImageTransport(
            IMG.GenTransportResult(
                status_code=200,
                content_type="application/json",
                body_bytes=truncated_json,
                t0=5.0,
                end_t=14.1,
            )
        )
        res = IMG.probe_station(_cand(), tr, timeout=30.0, now_fn=FIXED_NOW)
        self.assertTrue(res["retained"])
        self.assertEqual(res["record"]["imageActualPx"], "2048x2048")


class ModelSelectionAndSecurityTests(unittest.TestCase):
    def test_model_priority_and_skip_4k_video(self) -> None:
        self.assertEqual(
            IMG.pick_image_model(["dall-e-3", "gpt-image-2", "flux-schnell", "gpt-image-2-4k"]),
            "flux-schnell",
        )
        self.assertEqual(
            IMG.pick_image_model(["bfl/flux-3.1-video-fast", "gpt-image-2-4k", "z-image-turbo", "dall-e-3"]),
            "z-image-turbo",
        )
        self.assertEqual(
            IMG.pick_image_model(["[企业级4K]gpt-image-2", "kolors", "gpt-image-2"]),
            "kolors",
        )
        self.assertEqual(
            IMG.pick_image_model(["gpt-image-2-4k", "sora-2-video", "veo-3-video"]),
            None,
        )

    def test_checked_json_blocks_secret_leaks_and_stats_exact(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            out_path = Path(td) / "image-truth-fingerprints.json"
            doc = IMG.build_output_document(
                attempted=10,
                by_domain={
                    "a.example.com": {
                        "probedAt": "2026-12-20T20:30:00Z",
                        "imageModel": "flux-schnell",
                        "requestedPx": "1024x1024",
                        "imageActualPx": "1024x1024",
                        "imageLatencyMs": 5000,
                    },
                    "b.example.com": {
                        "probedAt": "2026-12-20T20:30:00Z",
                        "imageModel": "gpt-image-2",
                        "requestedPx": "1024x1024",
                        "imageActualPx": "768x768",
                        "imageLatencyMs": 4200,
                    },
                    "c.example.com": {
                        "probedAt": "2026-12-20T20:30:00Z",
                        "imageModel": "dall-e-3",
                        "requestedPx": "1024x1024",
                        "imageActualPx": "2048x2048",
                        "imageLatencyMs": 9100,
                    },
                },
                now_fn=FIXED_NOW,
            )
            self.assertEqual(doc["schema"], "image_truth_fingerprints_v1")
            self.assertEqual(
                doc["stats"],
                {"attempted": 10, "probed": 3, "exact1024": 1, "downscaled": 1, "higherRes": 1},
            )
            written = IMG.write_sanitized_output(doc, out_path, secrets=["sk-secret-key-123456"])
            self.assertTrue(out_path.is_file())
            self.assertIn("image_truth_fingerprints_v1", written)

            # Leaking api_key, email, bearer token, or explicit secret MUST be blocked before write
            for bad_val in (
                "sk-live9876543210",
                "owner@example.com",
                "Bearer supersecret",
                "eyJhbGciOiJIUzI1NiJ9.eyJzdWIiOiIxIn0.sig12345",
                "explicitsecret777",
            ):
                leaky = json.loads(json.dumps(doc))
                leaky["byDomain"]["a.example.com"]["imageModel"] = bad_val
                bad_out = Path(td) / "blocked.json"
                with self.assertRaises(ValueError):
                    IMG.write_sanitized_output(leaky, bad_out, secrets=["explicitsecret777"])
                self.assertFalse(bad_out.exists())

    def test_vault_readonly_and_min_balance_025_filter(self) -> None:
        with tempfile.TemporaryDirectory() as td:
            root = Path(td)
            db_path = root / "vault.db"
            conn = sqlite3.connect(db_path)
            conn.execute(
                "CREATE TABLE stations (domain TEXT, system_type TEXT, status TEXT, api_key TEXT, quota_info TEXT)"
            )
            conn.executemany(
                "INSERT INTO stations VALUES (?, ?, ?, ?, ?)",
                [
                    ("ok1.example.com", "new-api", "LOGGED_IN", "sk-key-ok1-123456", '{"quota": 250000}'),   # $0.50
                    ("ok2.example.com", "sub2api", "LOGGED_IN", "sk-key-ok2-123456", '{"balance": 0.25}'),    # $0.25
                    ("low.example.com", "sub2api", "LOGGED_IN", "sk-key-low-123456", '{"balance": 0.24}'),    # < $0.25
                    ("low2.example.com", "new-api", "LOGGED_IN", "sk-key-low2-1234", '{"quota": 100000}'),    # $0.20
                    ("agentied.top", "new-api", "LOGGED_IN", "sk-key-self-1234", '{"quota": 5000000}'),       # self
                ],
            )
            conn.commit()
            conn.close()

            with IMG.open_vault_readonly(db_path) as ro_conn:
                with self.assertRaises(sqlite3.OperationalError):
                    ro_conn.execute("UPDATE stations SET status='HACKED'")

            stations_path = root / "stations.json"
            stations_path.write_text(
                json.dumps(
                    {
                        "schema": 1,
                        "rows": [
                            ["ok1.example.com", "O1", "A", 90.0, 1, "active"],
                            ["ok2.example.com", "O2", "A", 88.0, 1, "active"],
                            ["low.example.com", "L1", "A", 95.0, 1, "active"],
                            ["low2.example.com", "L2", "A", 94.0, 1, "active"],
                            ["agentied.top", "Self", "A", 99.0, 1, "active"],
                        ],
                    }
                ),
                encoding="utf-8",
            )
            pf_path = root / "postlogin.json"
            pf_path.write_text(
                json.dumps(
                    {
                        "stations": {
                            "ok1.example.com": {"l2_state": "ok", "l2_models": {"sample": ["gpt-image-2", "gpt-image-2-4k"]}},
                            "ok2.example.com": {"l2_state": "ok", "l2_models": {"sample": ["gpt-4o-mini"]}},
                            "low.example.com": {"l2_state": "ok", "l2_models": {"sample": ["flux-schnell"]}},
                            "low2.example.com": {"l2_state": "ok", "l2_models": {"sample": ["flux-schnell"]}},
                        }
                    }
                ),
                encoding="utf-8",
            )
            raw_dir = root / "raw"
            raw_dir.mkdir()
            # ok2 has flux-schnell in raw pricing.data (simulating truncated l2_models.sample)
            (raw_dir / "ok2.example.com.json.gz").write_bytes(
                gzip.compress(
                    json.dumps(
                        {
                            "status": {"quota_per_unit": 500000},
                            "pricing": {
                                "data": [
                                    {"model_name": "flux-schnell", "enable_groups": ["default"], "quota_type": 1, "model_price": 0.02}
                                ]
                            },
                        }
                    ).encode("utf-8")
                )
            )

            cands = IMG.load_candidates(
                vault_db=db_path,
                limit=10,
                min_balance=0.25,
                stations_path=stations_path,
                postlogin_facts=pf_path,
                raw_dir=raw_dir,
            )
            self.assertEqual([c["domain"] for c in cands], ["ok1.example.com", "ok2.example.com"])
            self.assertEqual(cands[0]["model"], "gpt-image-2")
            self.assertEqual(cands[1]["model"], "flux-schnell")

    def test_urllib_transport_guards_n_size_4k_and_ssrf(self) -> None:
        resolver = _fake_resolver({"internal.example": ["10.1.2.3"]})
        tr = IMG.UrllibImageTransport(proxy=None, resolver=resolver)
        with self.assertRaises(ValueError):
            tr.post_image_generation(
                "https://relay.example.com/v1/images/generations",
                "sk-test-12345678",
                {"model": "flux-schnell", "prompt": "cube", "n": 2, "size": "1024x1024"},
                timeout=5.0,
            )
        with self.assertRaises(ValueError):
            tr.post_image_generation(
                "https://relay.example.com/v1/images/generations",
                "sk-test-12345678",
                {"model": "flux-schnell", "prompt": "cube", "n": 1, "size": "4096x4096"},
                timeout=5.0,
            )
        with self.assertRaises(ValueError):
            tr.post_image_generation(
                "https://relay.example.com/v1/images/generations",
                "sk-test-12345678",
                {"model": "gpt-image-2-4k", "prompt": "cube", "n": 1, "size": "1024x1024"},
                timeout=5.0,
            )
        # Real fetch_image_head must fail-closed with ssrf_blocked before any network I/O
        for bad in ("http://example.com/a.png", "https://127.0.0.1/a.png", "https://internal.example/a.png"):
            res = tr.fetch_image_head(bad, timeout=5.0)
            self.assertFalse(res.ok)
            self.assertEqual(res.error_kind, "ssrf_blocked")


if __name__ == "__main__":
    unittest.main()
