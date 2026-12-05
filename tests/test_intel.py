import io
import sys
import tempfile
import unittest
import zipfile
from datetime import datetime, timezone
from pathlib import Path
from unittest.mock import patch

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import intel as I  # noqa: E402


class IntelTests(unittest.TestCase):
    def test_parse_rdap_bootstrap_maps_tlds_and_normalizes_slash(self):
        doc = {
            "services": [
                [["com", "net"], ["http://fallback.test/v1", "https://rdap.verisign.com/com/v1"]],
                [[".top"], ["https://rdap.zdnsgtld.com/top/"]],
            ]
        }
        m = I.parse_rdap_bootstrap(doc)
        self.assertEqual(m["com"], "https://rdap.verisign.com/com/v1/")
        self.assertEqual(m["net"], "https://rdap.verisign.com/com/v1/")
        self.assertEqual(m["top"], "https://rdap.zdnsgtld.com/top/")
        self.assertEqual(I._rdap_base_for("api.example.com", m), "https://rdap.verisign.com/com/v1/")
        self.assertIsNone(I._rdap_base_for("example.unknown", m))

    def test_parse_rdap_domain_extracts_dates_age_and_registrar(self):
        now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        rdap = {
            "events": [
                {"eventAction": "registration", "eventDate": "2024-11-30T00:00:00Z"},
                {"eventAction": "expiration", "eventDate": "2027-11-30T00:00:00Z"},
            ],
            "entities": [
                {
                    "roles": ["registrar"],
                    "vcardArray": ["vcard", [["version", {}, "text", "4.0"], ["fn", {}, "text", "Cloudflare, Inc."]]],
                }
            ],
        }
        got = I.parse_rdap_domain(rdap, now)
        self.assertEqual(got["domain_registered_at"], "2024-11-30")
        self.assertEqual(got["domain_expires_at"], "2027-11-30")
        self.assertEqual(got["domain_age_days"], 730)
        self.assertEqual(got["registrar"], "Cloudflare, Inc.")

    def test_parse_cnnic_whois_extracts_dates_and_registrar(self):
        now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        raw = (
            "Domain Name: example.cn\n"
            "Sponsoring Registrar: 阿里云计算有限公司（万网）\n"
            "Registration Time: 2023-05-01 10:00:00\n"
            "Expiration Time: 2028-05-01 10:00:00\n"
        )
        got = I.parse_cnnic_whois(raw, now)
        self.assertEqual(got["domain_registered_at"], "2023-05-01")
        self.assertEqual(got["domain_expires_at"], "2028-05-01")
        self.assertEqual(got["registrar"], "阿里云计算有限公司（万网）")
        self.assertGreater(got["domain_age_days"], 1000)

    def test_parse_generic_whois_top_io_me_hk_formats(self):
        now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        for sample, exp_reg, exp_exp, exp_rar in (
            (
                "Domain Name: agentied.top\nRegistrar: Alibaba Cloud Computing Ltd.\nCreation Date: 2026-10-06T18:24:14Z\nRegistry Expiry Date: 2027-10-06T18:24:14Z\n",
                "2026-10-06", "2027-10-06", "Alibaba Cloud Computing Ltd.",
            ),
            (
                "Domain Name: 0x1c.io\nRegistrar: Namecheap, Inc.\nCreated On: 03-08-2023\nExpiry Date: 03-08-2027\n",
                "2023-08-03", "2027-08-03", "Namecheap, Inc.",
            ),
            (
                "Domain Name: example.hk\nDomain Name Commencement Date: 2022.04.15\nExpiry Date: 2028.04.15\nRegistrar: HKDNR\n",
                "2022-04-15", "2028-04-15", "HKDNR",
            ),
        ):
            got = I.parse_generic_whois(sample, now)
            self.assertEqual(got["domain_registered_at"], exp_reg, sample)
            self.assertEqual(got["domain_expires_at"], exp_exp, sample)
            self.assertEqual(got["registrar"], exp_rar, sample)
            self.assertGreaterEqual(got["domain_age_days"], 0)
            self.assertLessEqual(got["domain_age_days"], 11500)

    def test_fetch_domain_age_fast_routes_whois_and_skips_rdap_org_when_authoritative_base_exists(self):
        now = datetime(2026, 11, 30, 0, 0, tzinfo=timezone.utc)
        whois_ok = {"domain_registered_at": "2024-01-01", "domain_expires_at": "2027-01-01", "domain_age_days": 1064, "registrar": "TestReg"}
        rdap_ok = {
            "events": [{"eventAction": "registration", "eventDate": "2025-01-01T00:00:00Z"}],
            "entities": [],
        }

        # 1. WHOIS-known TLD without RDAP bootstrap hits _whois_port43 first and does not touch rdap.org
        with patch.object(I, "_whois_port43", return_value=whois_ok) as m_who, patch.object(I, "_http_get_json") as m_http:
            got = I.fetch_domain_age_fast("example.io", now, bootstrap={})
            self.assertEqual(got["domain_age_days"], 1064)
            m_who.assert_called_once()
            m_http.assert_not_called()

        # 2. TLD with authoritative RDAP bootstrap calls authoritative RDAP then falls back to _whois_port43 (never rdap.org)
        calls: list[str] = []

        def fake_http(url: str, timeout: float = 5.0):
            calls.append(url)
            return (404, None) if "verisign" in url else (200, rdap_ok)

        with patch.object(I, "_http_get_json", side_effect=fake_http), patch.object(I, "_whois_port43", return_value=whois_ok) as m_who:
            got2 = I.fetch_domain_age_fast("example.com", now, bootstrap={"com": "https://rdap.verisign.com/com/v1/"})
            self.assertEqual(got2["domain_age_days"], 1064)
            self.assertEqual(calls, ["https://rdap.verisign.com/com/v1/domain/example.com"])
            m_who.assert_called_once()

    def test_load_bulk_ranks_parses_tranco_umbrella_zips_and_majestic_csv(self):
        with tempfile.TemporaryDirectory() as td:
            cdir = Path(td)
            with zipfile.ZipFile(cdir / "tranco-top-1m.csv.zip", "w") as zf:
                zf.writestr("top-1m.csv", "1234,alpha-relay.com\n999999,other.org\n")
            with zipfile.ZipFile(cdir / "umbrella-top-1m.csv.zip", "w") as zf:
                zf.writestr("top-1m.csv", "5678,api.alpha-relay.com\n42,big.test\n")
            (cdir / "majestic_million.csv").write_text(
                "GlobalRank,TldRank,Domain,TLD,RefSubNets,RefIPs,IDN_Domain,IDN_TLD,PrevGlobalRank,PrevTldRank,PrevRefSubNets,PrevRefIPs\n"
                "888,10,alpha-relay.com,com,321,654,alpha-relay.com,com,900,11,300,600\n",
                encoding="utf-8",
            )
            with patch.object(I, "relay_intel", None):
                tr, um, mj = I.load_bulk_ranks(
                    {"alpha-relay.com", "api.alpha-relay.com"},
                    cache_dir=cdir,
                    allow_network=False,
                )
            self.assertEqual(tr, {"alpha-relay.com": 1234})
            self.assertEqual(um, {"api.alpha-relay.com": 5678})
            self.assertEqual(mj, {"alpha-relay.com": (888, 321, 654)})


if __name__ == "__main__":
    unittest.main()
