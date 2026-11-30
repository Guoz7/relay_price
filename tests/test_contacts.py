import csv
import gzip
import json
import re
import shutil
import sys
import tempfile
import unittest
from collections import defaultdict
from datetime import datetime, timezone
from pathlib import Path

ROOT = Path(__file__).resolve().parent.parent
sys.path.insert(0, str(ROOT / "tools"))
import contacts as CT  # noqa: E402
import build as B  # noqa: E402
import pricing as P  # noqa: E402
import psl  # noqa: E402
import timeseries as TS  # noqa: E402


class ContactsTests(unittest.TestCase):
    def test_extract_contacts_agentied_apiyi_sub2api_and_noise_filters(self):
        # 1. Agentied notice QQ group + New API status docs
        c_ag = CT.extract_contacts(
            {
                "notice": "## 重要通知\n请大家一定加群：1094119774\n客服QQ：88412239\n发卡小店：https://shop.example-relay.cn/buy\n联系邮箱：support@agentied.top 或 icon@2x.png 和 noreply@agentied.top",
                "about": "<p>TG 联系 <a href='https://t.me/agentied_sup'>@agentied_sup</a> · 微信客服：Agentied_KF · Discord https://discord.gg/AbCdEf9</p>",
            },
            status_obj={"docs_link": "https://agentied.top/docs/", "footer_html": "<p>QQ群: 20261130 应该被当日期过滤</p>"},
            domain="agentied.top",
        )
        self.assertEqual(c_ag["qq_groups"], ["1094119774"])
        self.assertEqual(c_ag["qq_accounts"], ["88412239"])
        self.assertEqual(c_ag["telegram"], ["https://t.me/agentied_sup"])
        self.assertEqual(c_ag["wechat"], ["Agentied_KF"])
        self.assertEqual(c_ag["discord"], ["https://discord.gg/AbCdEf9"])
        self.assertEqual(c_ag["emails"], ["support@agentied.top"])
        self.assertIn("https://agentied.top/docs/", c_ag["docs_urls"])
        self.assertEqual(c_ag["shop_urls"], ["https://shop.example-relay.cn/buy"])
        self.assertNotIn("20261130", c_ag["qq_groups"])

        # 2. APIYI style WechatInfo + DocumentInfo + TG handle near context
        c_yi = CT.extract_contacts(
            {"notice": "遇到问题请联系 TG @apiyi_helpdesk 或查看文档"},
            status_obj={
                "WechatInfo": "https://work.weixin.qq.com/kfid/kfc9adfd5810ece25ec",
                "DocumentInfo": "https://docs.apiyi.com",
                "top_up_link": "https://api.apiyi.com/account/topup/recharge",
            },
            domain="api.apiyi.com",
        )
        self.assertEqual(c_yi["wechat"], ["https://work.weixin.qq.com/kfid/kfc9adfd5810ece25ec"])
        self.assertEqual(c_yi["telegram"], ["https://t.me/apiyi_helpdesk"])
        self.assertEqual(c_yi["docs_urls"], ["https://docs.apiyi.com"])
        self.assertEqual(c_yi["shop_urls"], ["https://api.apiyi.com/account/topup/recharge"])

        # 3. Sub2API contact_info + custom_menu_items + invalid deeplinks ignored
        c_sub = CT.extract_contacts(
            {},
            status_obj={
                "contact_info": "售后QQ群 987654321 · Email hi@subrelay.cc",
                "doc_url": "https://my.feishu.cn/wiki/XScMwrIFxiavxdk",
                "custom_menu_items": [
                    {"label": "充值页面", "url": " https://subrelay.cc/pay "},
                    {"label": "工单客服", "url": "https://crisp.chat/chat/subrelay"},
                    {"label": "导入客户端", "url": "cherrystudio://providers/api-keys"},
                ],
            },
            domain="subrelay.cc",
        )
        self.assertEqual(c_sub["qq_groups"], ["987654321"])
        self.assertEqual(c_sub["emails"], ["hi@subrelay.cc"])
        self.assertEqual(c_sub["docs_urls"], ["https://my.feishu.cn/wiki/XScMwrIFxiavxdk"])
        self.assertEqual(c_sub["shop_urls"], ["https://subrelay.cc/pay"])
        self.assertEqual(c_sub["support_urls"], ["https://crisp.chat/chat/subrelay"])

    def test_merge_station_contact_preserves_history(self):
        old = {
            "first_seen": "2026-11-20T00:00:00+00:00",
            "last_seen": "2026-11-20T00:00:00+00:00",
            "qq_groups": ["1094119774"],
            "telegram": ["https://t.me/old_group"],
            "notice_excerpt": "加群：1094119774",
            "sources": ["notice"],
        }
        new = {
            "telegram": ["https://t.me/new_channel"],
            "emails": ["ops@example-relay.cc"],
            "sources": ["about"],
        }
        merged = CT.merge_station_contact(old, new, "2026-11-30T08:00:00+00:00")
        self.assertEqual(merged["first_seen"], "2026-11-20T00:00:00+00:00")
        self.assertEqual(merged["last_seen"], "2026-11-30T08:00:00+00:00")
        self.assertEqual(merged["qq_groups"], ["1094119774"])
        self.assertEqual(merged["telegram"], ["https://t.me/old_group", "https://t.me/new_channel"])
        self.assertEqual(merged["emails"], ["ops@example-relay.cc"])
        self.assertEqual(merged["notice_excerpt"], "加群：1094119774")

    def test_fact_sheet_renders_preserved_contacts(self):
        st = {"topup_mode": "unknown", "groups": [], "endpoints": []}
        html = B.fact_sheet("agentied.top", st, [], contact={
            "qq_groups": ["1094119774"],
            "telegram": ["https://t.me/agentied_sup"],
            "docs_urls": ["https://agentied.top/docs/"],
            "shop_urls": ["https://agentied.top/topup"],
        })
        self.assertIn("公开联系方式", html)
        self.assertIn("QQ群 1094119774", html)
        self.assertIn("https://t.me/agentied_sup", html)
        self.assertIn("https://agentied.top/docs/", html)

    def test_station_page_hides_contacts_and_raw_kv_in_details_drawers(self):
        cfg = B.load_json(ROOT / "config.json", {})
        now = datetime(2026, 11, 30, 8, 0, tzinfo=timezone.utc)
        dom = "agentied.top"
        pricing = {
            "data": [{"model_name": "deepseek-v4.1-flash", "quota_type": 0, "model_ratio": 1.0,
                      "completion_ratio": 2.0, "cache_ratio": 0.5, "enable_groups": ["default"]}],
            "group_ratio": {"default": 1.0},
            "usable_group": {"default": "默认分组"},
        }
        status = {"system_name": "Agentied", "price": 7.0, "usd_exchange_rate": 7.0,
                  "quota_per_unit": 500000, "version": "v1.0.0"}
        qs, meta = P.normalize_station(dom, pricing, status)
        st = dict(meta)
        st.update({"display_name": "Agentied", "fetched_at": now, "parsed": 1,
                   "http_status": 200, "endpoints": ["openai"]})
        stations = {dom: st}
        by_station = {dom: qs}
        by_model = defaultdict(list)
        for q in qs:
            by_model[q.canonical].append(q)
        intel = psl.sanitize_intel({dom: {"domain_age_days": 365}})
        md = B.compute_station_scores(stations, by_station, intel, {}, cfg, {}, stability_map={}, now=now, monitored=True)
        B.compute_quote_scores(by_model, stations, cfg)
        specs = B.MS.load_model_specs(B.DATA)
        cx = B.consumer_context(stations, by_station, specs, cfg, [], ledger=TS.empty_ledger(),
                                intel=intel, run_stats={}, stability_map={}, monitored=True)
        contacts_map = {
            dom: {
                "qq_groups": ["1094119774"],
                "qq_accounts": ["88412239"],
                "telegram": ["https://t.me/agentied_sup"],
                "docs_urls": ["https://agentied.top/docs/"],
                "shop_urls": ["https://agentied.top/topup"],
            }
        }
        tmp = Path(tempfile.mkdtemp(prefix="rc-ct-"))
        old_dist = B.DIST
        B.DIST = tmp
        try:
            B.copy_assets(tmp)
            site = B.Site(cfg, now, "t1")
            B.build_station_pages(
                site, stations, by_station, intel, [], cfg,
                run_stats={}, stability_map={}, reviews_map={},
                market_dims=md, market_px=B.flagship_market(by_model, specs, cfg),
                cx=cx, contacts_map=contacts_map,
            )
            site.flush()
        finally:
            B.DIST = old_dist

        try:
            html = (tmp / "site" / dom / "index.html").read_text(encoding="utf-8")
            drawer = re.search(r'<details class="adv-drawer">.*?</details>', html, re.S)
            self.assertIsNotNone(drawer)
            self.assertIn("公开联系方式", drawer.group(0))
            self.assertIn("QQ群 1094119774", drawer.group(0))
            self.assertIn("raw-kv", html)
            visible_without_details = re.sub(r"<details\b[^>]*>.*?</details>", "", html, flags=re.S)
            self.assertNotIn("公开联系方式", visible_without_details)
            self.assertNotIn("QQ群 1094119774", visible_without_details)
            self.assertNotIn("88412239", visible_without_details)
            self.assertNotIn("raw-kv", visible_without_details)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_export_qq_datasets_extracts_emails_dedups_and_writes_utf8_sig(self):
        tmp = Path(tempfile.mkdtemp(prefix="rc-qq-"))
        try:
            data_dir = tmp / "data"
            ops_dir = data_dir / "ops"
            raw_dir = data_dir / "raw"
            raw_dir.mkdir(parents=True, exist_ok=True)
            ops_dir.mkdir(parents=True, exist_ok=True)

            contacts_doc = {
                "updated_at": "2026-11-30T08:00:00+00:00",
                "stations": {
                    "big.example.com": {
                        "first_seen": "2026-11-29T00:00:00+00:00",
                        "last_seen": "2026-11-30T00:00:00+00:00",
                        "qq_groups": ["123456789"],
                        "qq_accounts": ["555666777"],
                        "wechat": ["BigWechat"],
                        "emails": ["555666777@qq.com"],
                        "notice_excerpt": "大站通知群 123456789",
                    },
                    "mirror.example.com": {
                        "first_seen": "2026-11-29T00:00:00+00:00",
                        "last_seen": "2026-11-30T00:00:00+00:00",
                        "qq_groups": ["123456789"],
                        "qq_accounts": ["555666777"],
                        "notice_excerpt": "镜像站同群",
                    },
                    "emailonly.example.com": {
                        "first_seen": "2026-11-30T00:00:00+00:00",
                        "last_seen": "2026-11-30T00:00:00+00:00",
                        "emails": ["99887766@qq.com"],
                    },
                    "linkonly.example.com": {
                        "first_seen": "2026-11-30T00:00:00+00:00",
                        "last_seen": "2026-11-30T00:00:00+00:00",
                        "qq_groups": ["https://qm.qq.com/q/abcXYZ"],
                    },
                    "tgonly.example.com": {
                        "first_seen": "2026-11-30T00:00:00+00:00",
                        "last_seen": "2026-11-30T00:00:00+00:00",
                        "telegram": ["https://t.me/not_qq"],
                    },
                },
            }
            (data_dir / "station-contacts.json").write_text(
                json.dumps(contacts_doc, ensure_ascii=False), encoding="utf-8"
            )
            with (ops_dir / "station-ledger.csv").open("w", encoding="utf-8-sig", newline="") as fh:
                w = csv.writer(fh)
                w.writerow(["priority", "tier", "bucket", "domain", "site_name"])
                w.writerow([10, "stage1_public", "", "big.example.com", "大站一号"])
                w.writerow([20, "stage0_401_login", "", "mirror.example.com", "镜像站"])
                w.writerow([30, "stage0_sub2api", "", "emailonly.example.com", "邮箱站点"])
            for dom, n_models in (("big.example.com", 250), ("emailonly.example.com", 90)):
                snap = {"status": {"system_name": dom}, "pricing": {"data": [{"model_name": f"m{i}"} for i in range(n_models)]}}
                (raw_dir / f"{dom}.json.gz").write_bytes(gzip.compress(json.dumps(snap).encode("utf-8")))

            summary = CT.export_qq_datasets(data_dir, ops_dir)
            self.assertEqual(summary["stations_with_qq"], 4)
            self.assertEqual(summary["unique_qq_group_numbers"], 1)
            self.assertEqual(summary["unique_qq_group_links"], 1)
            self.assertEqual(summary["unique_qq_account_numbers"], 2)
            self.assertEqual(summary["unique_qq_account_email_only"], 1)

            st_csv = ops_dir / "station-qq-contacts.csv"
            self.assertTrue(st_csv.read_bytes().startswith(b"\xef\xbb\xbf"))
            with st_csv.open("r", encoding="utf-8-sig", newline="") as fh:
                rows = list(csv.DictReader(fh))
            self.assertEqual([r["domain"] for r in rows], [
                "big.example.com", "mirror.example.com", "emailonly.example.com", "linkonly.example.com"
            ])
            self.assertEqual(rows[0]["models_count"], "250")
            self.assertEqual(rows[2]["qq_account_numbers"], "99887766")

            with (ops_dir / "qq-groups-list.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                g_rows = list(csv.DictReader(fh))
            self.assertEqual(g_rows[0]["qq_group"], "123456789")
            self.assertEqual(g_rows[0]["kind"], "number")
            self.assertEqual(g_rows[0]["station_count"], "2")
            self.assertEqual(g_rows[0]["max_models"], "250")
            self.assertEqual(g_rows[1]["kind"], "link")

            with (ops_dir / "qq-accounts-list.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                a_rows = list(csv.DictReader(fh))
            self.assertEqual(a_rows[0]["qq_account"], "555666777")
            self.assertEqual(a_rows[0]["source"], "qq_email+qq_field")
            self.assertEqual(a_rows[0]["station_count"], "2")
            self.assertEqual(a_rows[1]["qq_account"], "99887766")
            self.assertEqual(a_rows[1]["source"], "qq_email")

            self.assertEqual(
                (ops_dir / "qq-group-numbers.txt").read_text(encoding="utf-8").splitlines(),
                ["123456789"],
            )
            self.assertEqual(
                (ops_dir / "qq-account-numbers.txt").read_text(encoding="utf-8").splitlines(),
                ["555666777", "99887766"],
            )
        finally:
            shutil.rmtree(tmp, ignore_errors=True)


if __name__ == "__main__":
    unittest.main()
