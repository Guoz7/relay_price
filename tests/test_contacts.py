import base64
import csv
import gzip
import json
import re
import shutil
import sys
import tempfile
import unittest
import urllib.parse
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
                (ops_dir / "qq-group-numbers-recommended.txt").read_text(encoding="utf-8").splitlines(),
                ["123456789"],
            )
            self.assertEqual(
                (ops_dir / "qq-account-numbers.txt").read_text(encoding="utf-8").splitlines(),
                ["555666777", "99887766"],
            )
            with (ops_dir / "qq-multi-group-stations.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                self.assertEqual(list(csv.DictReader(fh)), [])
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_multi_group_extraction_classification_and_recommendation(self):
        # 1. api.gpt.ge: 5 chained groups (first 4 full, last open) + support QQ
        c_gpt = CT.extract_contacts({
            "notice": (
                "售后Q群：927670701（已满）、378778694（已满）、813380936（已满）、"
                "538891668（已满）、623410757（加群永不失联，售后专群，售前与广告勿扰！）\n"
                "客服QQ：1500363666"
            )
        }, domain="api.gpt.ge")
        self.assertEqual(
            c_gpt["qq_groups"],
            ["927670701", "378778694", "813380936", "538891668", "623410757"],
        )
        self.assertEqual(c_gpt["qq_accounts"], ["1500363666"])
        for full_g in ("927670701", "378778694", "813380936", "538891668"):
            self.assertEqual(c_gpt["qq_group_meta"][full_g]["status"], "full", full_g)
        self.assertEqual(c_gpt["qq_group_meta"]["623410757"]["status"], "open")
        self.assertEqual(c_gpt["qq_group_meta"]["623410757"]["role"], "support")
        split_gpt = CT.pick_recommended_qq_groups(c_gpt)
        self.assertEqual(split_gpt["recommended"], ["623410757"])
        self.assertEqual(len(split_gpt["full"]), 4)
        self.assertEqual(CT.sort_qq_groups_for_display(c_gpt), ["623410757"])

        # 2. api.yutou.fun: circled numerals ①/② + chat vs notice + full filtering
        c_yt = CT.extract_contacts({
            "notice": (
                "芋头饭聊天①群群号：1132669659（已满）\n"
                "芋头饭聊天②群群号：1137304547\n"
                "芋头饭通知①群群号：1132672027（已满）\n"
                "芋头饭通知②群群号：1135160879"
            )
        }, domain="api.yutou.fun")
        self.assertEqual(
            c_yt["qq_groups"],
            ["1132669659", "1137304547", "1132672027", "1135160879"],
        )
        self.assertEqual(c_yt["qq_group_meta"]["1132669659"]["status"], "full")
        self.assertEqual(c_yt["qq_group_meta"]["1137304547"]["role"], "chat")
        self.assertEqual(c_yt["qq_group_meta"]["1137304547"]["seq"], 2)
        self.assertEqual(c_yt["qq_group_meta"]["1135160879"]["role"], "notice")
        split_yt = CT.pick_recommended_qq_groups(c_yt)
        self.assertEqual(split_yt["recommended"], ["1137304547"])
        self.assertEqual(split_yt["notice"], ["1135160879"])

        # 3. aoligei.cc: "1群已满，欢迎进2群1054559070交流/潜水" must NOT taint 2群 as full
        c_al = CT.extract_contacts({
            "notice": "1群已满，欢迎进2群1054559070交流/潜水"
        }, domain="aoligei.cc")
        self.assertEqual(c_al["qq_groups"], ["1054559070"])
        self.assertEqual(c_al["qq_group_meta"]["1054559070"]["status"], "open")
        self.assertEqual(c_al["qq_group_meta"]["1054559070"]["seq"], 2)

        # 4. api.aiaiai001.com & codex-pro.site multi-group & multi-QQ
        c_aia = CT.extract_contacts({
            "notice": "QQ1群：227075481（1群已满，进2群）\nQQ2群：942730038"
        })
        self.assertEqual(c_aia["qq_groups"], ["227075481", "942730038"])
        self.assertEqual(c_aia["qq_group_meta"]["227075481"]["status"], "full")
        self.assertEqual(CT.pick_recommended_qq_groups(c_aia)["recommended"], ["942730038"])

        c_codex = CT.extract_contacts({
            "notice": "QQ 1040858633 / 2983531459；QQ1群 991816840，QQ2群675191266"
        })
        self.assertEqual(c_codex["qq_accounts"], ["1040858633", "2983531459"])
        self.assertEqual(c_codex["qq_groups"], ["991816840", "675191266"])
        self.assertEqual(c_codex["qq_group_meta"]["991816840"]["seq"], 1)
        self.assertEqual(c_codex["qq_group_meta"]["675191266"]["seq"], 2)

        # 5. Misclassification guards (群主/客服 vs QQ技术群/五群)
        c_mis = CT.extract_contacts({
            "notice": (
                "qq售后技术群：717479863\n"
                "加入 QQ五群：1135901723\n"
                "欢迎加群qq1054060337，领鸡蛋\n"
                "如需帮助，请加QQ群联系客服：1051151613\n"
                "如有微信支付需求联系QQ群群主3131547355\n"
                "加企鹅客服 262877324\n"
                "进群或者联系qq1439346723 发id领测试额度 149635520"
            )
        })
        self.assertEqual(c_mis["qq_groups"], ["717479863", "1135901723", "1054060337", "1051151613"])
        self.assertEqual(c_mis["qq_accounts"], ["3131547355", "262877324", "1439346723"])
        self.assertNotIn("149635520", c_mis["qq_groups"])
        self.assertNotIn("149635520", c_mis["qq_accounts"])

        # 6. qun.qq.com busi_data decoding + broken URL cleanup
        b64 = base64.b64encode(json.dumps({"groupCode": "1006877439", "uin": "360062589"}).encode()).decode()
        share_url = f"https://qun.qq.com/universal-share/share?ac=1&busi_data={urllib.parse.quote(b64)}"
        c_url = CT.extract_contacts({
            "notice": (
                f"售后群：{share_url}\n"
                "备用：https://qm.qq.com/q/9eTgl3dyBW(1084012604\n"
                "通知：https://qm.qq.com/q/RQF43TeLSc\\n进群可获取通知"
            )
        })
        self.assertEqual(
            c_url["qq_groups"],
            ["1006877439", "https://qm.qq.com/q/9eTgl3dyBW", "https://qm.qq.com/q/RQF43TeLSc"],
        )
        self.assertEqual(c_url["qq_link_sharers"], ["360062589"])
        self.assertEqual(c_url["qq_group_meta"]["1006877439"]["join_url"], share_url)

        # 7. merge_station_contact fixes legacy misclassified group & malformed URLs
        legacy = {
            "first_seen": "2026-11-29T00:00:00+00:00",
            "last_seen": "2026-11-29T00:00:00+00:00",
            "qq_groups": ["3131547355", "633760438", "https://qm.qq.com/q/9eTgl3dyBW(1084012604"],
            "qq_accounts": ["717479863"],
            "notice_excerpt": "联系QQ群群主3131547355 | qq售后技术群：717479863 | 交流群：633760438",
        }
        cleaned = CT.merge_station_contact(legacy, {}, "2026-11-30T09:00:00+00:00")
        self.assertIn("717479863", cleaned["qq_groups"])
        self.assertIn("https://qm.qq.com/q/9eTgl3dyBW", cleaned["qq_groups"])
        self.assertNotIn("3131547355", cleaned["qq_groups"])
        self.assertIn("3131547355", cleaned["qq_accounts"])

        # 8. export_qq_datasets multi-group CSV + recommended txt + multi_domain_type
        tmp = Path(tempfile.mkdtemp(prefix="rc-multiqq-"))
        try:
            d_dir = tmp / "data"
            o_dir = d_dir / "ops"
            o_dir.mkdir(parents=True, exist_ok=True)
            doc = {
                "stations": {
                    "api.gpt.ge": c_gpt | {"first_seen": "2026-11-30T00:00:00+00:00", "last_seen": "2026-11-30T00:00:00+00:00"},
                    "8s.hk": {
                        "qq_groups": ["https://qm.qq.com/q/ZuzDm3ReA8", "https://qm.qq.com/q/9UVAoW9g5i"],
                        "qq_accounts": ["1934312"],
                        "notice_excerpt": "八秒聚合Ai技术交流群",
                    },
                    "api.aigcbest.top": {
                        "qq_groups": ["https://qm.qq.com/q/9UVAoW9g5i"],
                        "qq_accounts": ["1218586870"],
                        "notice_excerpt": "AIGCBest 客服公告",
                    },
                }
            }
            (d_dir / "station-contacts.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            sm = CT.export_qq_datasets(d_dir, o_dir)
            self.assertEqual(sm["stations_multi_group"], 2)
            self.assertEqual(sm["recommended_qq_group_numbers"], 1)
            self.assertEqual(sm["full_qq_groups"], 4)
            rec_nums = (o_dir / "qq-group-numbers-recommended.txt").read_text(encoding="utf-8").splitlines()
            self.assertEqual(rec_nums, ["623410757"])
            with (o_dir / "qq-multi-group-stations.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                m_rows = list(csv.DictReader(fh))
            self.assertEqual(m_rows[0]["domain"], "8s.hk")
            self.assertEqual(m_rows[1]["recommended_qq_groups"], "623410757")
            with (o_dir / "qq-groups-list.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                g_map = {r["qq_group"]: r for r in csv.DictReader(fh)}
            self.assertEqual(g_map["https://qm.qq.com/q/9UVAoW9g5i"]["multi_domain_type"], "template_suspect")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_business_profile_qr_images_filtering_clustering_and_factsheet(self):
        # 1. Business profile + QR images + shop_urls bad host filtering
        rec = CT.extract_contacts(
            {
                "home": (
                    "支持支付宝、微信支付与 Stripe，自助发卡：https://pay.ldxp.cn/shop/ABCD1234\n"
                    "禁止引用本地教程 http://127.0.0.1:8080 和视频 https://www.bilibili.com/video/BV123\n"
                    "充值后概不退款，额度永久有效！企业合作可开发票。\n"
                    "提供 Claude Code 周卡、Codex 月卡套餐；新用户注册送体验额度，每日签到领积分，诚招代理。\n"
                    "充值比例：1元=1美元 | 沪ICP备2025012345号-1\n"
                    "![售后QQ群二维码](https://cdn.example-relay.cn/assets/qrcode_qq.jpg)\n"
                    "![站标](https://cdn.example-relay.cn/assets/logo.png)\n"
                ),
            },
            status_obj={
                "system_name": "DemoRelay",
                "register_enabled": True,
                "self_use_mode_enabled": False,
                "QuotaExpireEnabled": False,
                "wechat_qrcode": "https://cdn.example-relay.cn/wx_kf.png",
                "logo": "https://cdn.example-relay.cn/brand-mark.webp",
                "StatusPageUrl": "https://status.example-relay.cn/",
                "announcements": [
                    {"publishDate": "2026-11-28T09:00:00Z", "content": "恢复支付宝充值"},
                    {"publishDate": "2026-11-10T09:00:00Z", "content": "旧公告"},
                ],
                "api_info": [
                    {"route": "主站", "url": "https://api.example-relay.cn/v1"},
                    {"route": "备用", "url": "https://hk.example-relay.cn/v1"},
                ],
            },
            domain="api.example-relay.cn",
        )
        self.assertEqual(rec["shop_urls"], ["https://pay.ldxp.cn/shop/ABCD1234"])
        self.assertEqual(rec["qr_images"], [
            "https://cdn.example-relay.cn/wx_kf.png",
            "https://cdn.example-relay.cn/assets/qrcode_qq.jpg",
        ])
        biz = rec["business"]
        self.assertEqual(biz["refund_policy"], "non_refundable")
        self.assertEqual(biz["quota_expiry"], "never")
        self.assertTrue(biz["invoice_supported"])
        self.assertTrue(biz["agency_wholesale"])
        self.assertIs(biz["register_enabled"], True)
        self.assertEqual(biz["last_announcement_at"], "2026-11-28")
        self.assertEqual(biz["icp_no"], "沪ICP备2025012345号-1")
        self.assertEqual(biz["claimed_topup_rate_cny"], 1.0)
        self.assertEqual(biz["mirror_domains"], ["hk.example-relay.cn"])
        for p in ("weekly_card", "monthly_card", "claude_code_plan", "codex_plan"):
            self.assertIn(p, biz["plans"])
        self.assertIn("signup_bonus", biz["trial_offer"])
        self.assertIn("checkin", biz["trial_offer"])
        for pm in ("alipay", "wechat_pay", "stripe", "card_shop"):
            self.assertIn(pm, biz["pay_methods"])

        # 2. fact_sheet renders business rows inside adv-drawer, never outside <details>
        fs_html = B.fact_sheet("api.example-relay.cn", {"topup_mode": "unknown", "groups": [], "endpoints": []}, [], contact=rec)
        for label in ("支付方式", "支付宝", "充值后不退", "额度长期有效", "支持开票", "周卡", "2026-11-28", "沪ICP备2025012345号-1"):
            self.assertIn(label, fs_html)

        # 3. export_ops_datasets Union-Find owner clustering & station-business-profile.csv
        tmp = Path(tempfile.mkdtemp(prefix="rc-ops-"))
        try:
            d_dir = tmp / "data"
            o_dir = d_dir / "ops"
            o_dir.mkdir(parents=True, exist_ok=True)
            doc = {
                "stations": {
                    "api.example-relay.cn": rec | {"qq_groups": ["555111222"]},
                    "hk.example-relay.cn": {
                        "qq_groups": ["555111222"],
                        "business": {"logo_url": "https://cdn.example-relay.cn/brand-mark.webp", "agency_wholesale": True},
                    },
                    "third.otherdomain.vip": {
                        "shop_urls": ["https://pay.ldxp.cn/shop/ABCD1234"],
                        "qq_accounts": ["777888999"],
                    },
                    "solo.site": {
                        "qq_accounts": ["111222333"],
                        "business": {"pay_methods": ["alipay"]},
                    },
                }
            }
            (d_dir / "station-contacts.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            (d_dir / "intel.json").write_text(json.dumps({"api.example-relay.cn": {"domain_age_days": 400}}), encoding="utf-8")
            summary = CT.export_ops_datasets(d_dir, o_dir)
            self.assertEqual(summary["stations_exported"], 4)
            self.assertEqual(summary["owner_clusters"], 1)
            self.assertEqual(summary["stations_in_clusters"], 3)
            with (o_dir / "owner-clusters.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                c_rows = list(csv.DictReader(fh))
            self.assertEqual(len(c_rows), 1)
            self.assertEqual(c_rows[0]["station_count"], "3")
            self.assertIn("third.otherdomain.vip", c_rows[0]["domains"])
            with (o_dir / "station-business-profile.csv").open("r", encoding="utf-8-sig", newline="") as fh:
                p_map = {r["domain"]: r for r in csv.DictReader(fh)}
            self.assertEqual(p_map["api.example-relay.cn"]["domain_age_days"], "400")
            self.assertEqual(p_map["api.example-relay.cn"]["cluster_id"], "C0001")
            self.assertEqual(p_map["solo.site"]["cluster_id"], "")
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_false_positive_wechat_tg_and_logo_guards(self) -> None:
        # 1. Generic payment/brand words and email handles must not leak into wechat / telegram
        rec = CT.extract_contacts({
            "notice": (
                "支付方式：微信 / Apple Pay / Stripe；充值说明：微信 Reply 查看；\n"
                "Telegram客服邮箱：ops@gmail.com；TG群：https://t.me/realrelay_group\n"
                "微信二维码：http://weixin.qq.com/r/mp/Pi88JPHEqKzXrbVH93os\n"
                "企微链接：https://work.weixin.qq.com/ct/wcde17fcd20aa700d39eeb5c6c8a6a10e508\n"
            ),
        })
        self.assertEqual(rec.get("emails"), ["ops@gmail.com"])
        self.assertEqual(rec.get("telegram"), ["https://t.me/realrelay_group"])
        wcs = rec.get("wechat") or []
        self.assertNotIn("Apple", wcs)
        self.assertNotIn("Stripe", wcs)
        self.assertNotIn("Reply", wcs)
        self.assertIn("http://weixin.qq.com/r/mp/Pi88JPHEqKzXrbVH93os", wcs)
        self.assertIn("https://work.weixin.qq.com/ct/wcde17fcd20aa700d39eeb5c6c8a6a10e508", wcs)

        # 2. _WECHAT_QR_URL_RE & merge_station_contact purge legacy noise
        qr_payload = (
            "http://weixin.qq.com/r/mp/Pi88JPHEqKzXrbVH93os\n"
            "https://work.weixin.qq.com/ct/wcde17fcd20aa700d39eeb5c6c8a6a10e508"
        )
        qr_hits = CT._WECHAT_QR_URL_RE.findall(qr_payload)
        self.assertIn("http://weixin.qq.com/r/mp/Pi88JPHEqKzXrbVH93os", qr_hits)
        self.assertIn("https://work.weixin.qq.com/ct/wcde17fcd20aa700d39eeb5c6c8a6a10e508", qr_hits)

        legacy = {
            "wechat": ["http://weixin.qq.com/r/mp", "Apple", "Stripe", "real_wx_kf123"],
            "telegram": ["https://t.me/gmail", "https://t.me/realrelay_group"],
            "first_seen": "2026-11-01T00:00:00Z",
        }
        cleaned = CT.merge_station_contact(legacy, {}, "2026-11-30T10:00:00Z")
        self.assertIsNotNone(cleaned)
        self.assertEqual(cleaned.get("wechat"), ["real_wx_kf123"])
        self.assertEqual(cleaned.get("telegram"), ["https://t.me/realrelay_group"])

        # 3. export_ops_datasets does not cluster on generic npmmirror/@lobehub or bare-root logos
        tmp = Path(tempfile.mkdtemp(prefix="rc-logo-guard-"))
        try:
            d_dir = tmp / "data"
            o_dir = d_dir / "ops"
            o_dir.mkdir(parents=True, exist_ok=True)
            doc = {
                "stations": {
                    "alpha.site": {
                        "qq_accounts": ["111222333"],
                        "business": {"logo_url": "https://registry.npmmirror.com/@lobehub/icons-static-svg/latest/files/icons/poe-color.svg"},
                    },
                    "beta.site": {
                        "qq_accounts": ["444555666"],
                        "business": {"logo_url": "https://registry.npmmirror.com/@lobehub/icons-static-svg/latest/files/icons/poe-color.svg"},
                    },
                    "gamma.site": {
                        "qq_accounts": ["777888999"],
                        "business": {"logo_url": "https://img.example.com/"},
                    },
                    "delta.site": {
                        "qq_accounts": ["999000111"],
                        "business": {"logo_url": "https://img.example.com/"},
                    },
                }
            }
            (d_dir / "station-contacts.json").write_text(json.dumps(doc, ensure_ascii=False), encoding="utf-8")
            summary = CT.export_ops_datasets(d_dir, o_dir)
            self.assertEqual(summary["owner_clusters"], 0)
            self.assertEqual(summary["stations_in_clusters"], 0)
        finally:
            shutil.rmtree(tmp, ignore_errors=True)

    def test_select_missing_business_targets(self) -> None:
        pool = {"new.site", "has-biz.site", "empty-biz.site", "contacts-only.site"}
        prev = {
            "has-biz.site": {"qq_groups": ["123456"], "business": {"pay_methods": ["alipay"]}},
            "empty-biz.site": {"qq_groups": ["234567"], "business": {}},
            "contacts-only.site": {"telegram": ["https://t.me/demo"]},
        }
        got = CT._select_missing_business_targets(pool, prev)
        self.assertEqual(got, ["contacts-only.site", "empty-biz.site", "new.site"])

    def test_notice_excerpt_redacts_secret_tokens(self) -> None:
        raw_tok = "sk-DuJ0PdmAbCdEfGhIjKlMnOpQrStUvWxYz1234567890czmV"
        rec = CT.extract_contacts({
            "notice": f"联系客服QQ：123456789，试用Key：{raw_tok}",
        })
        self.assertNotIn("sk-", rec.get("notice_excerpt") or "")
        self.assertIn("[redacted]", rec.get("notice_excerpt") or "")

        legacy = {"notice_excerpt": f"QQ群 987654321 体验key {raw_tok}"}
        merged = CT.merge_station_contact(legacy, {}, "2026-11-30T11:00:00Z")
        self.assertIsNotNone(merged)
        self.assertNotIn("sk-", merged.get("notice_excerpt") or "")
        self.assertIn("[redacted]", merged.get("notice_excerpt") or "")

        only_secret = CT.merge_station_contact({"notice_excerpt": raw_tok, "qq_groups": ["11223344"]}, {}, "2026-11-30T11:00:00Z")
        self.assertIsNotNone(only_secret)
        self.assertNotIn("notice_excerpt", only_secret)

    def test_signed_cloud_url_and_qq_context_sanitized(self) -> None:
        signed_logo = (
            "https://example-bucket.oss-cn-hongkong.aliyuncs.com/logo.png"
            "?Expires=1796066453&OSSAccessKeyId=LTAI5tAbCdEfGhIjKlMnOpQr&Signature=abc123%3D"
        )
        cleaned_logo = CT._clean_url(signed_logo)
        self.assertEqual(cleaned_logo, "https://example-bucket.oss-cn-hongkong.aliyuncs.com/logo.png")
        self.assertNotIn("LTAI", cleaned_logo or "")

        q_url = "https://qm.qq.com/cgi-bin/qm/qr?k=FddEYb1234567890AbCdEfGhIjKlMnOpQr&jump_from=webapi&authKey=xyz"
        rec = CT.extract_contacts({
            "notice": f"接入答疑 QQ 群：** 928101770（[点击一键加群]({q_url}))",
        })
        for meta in (rec.get("qq_group_meta") or {}).values():
            self.assertNotIn("k=FddEYb", str(meta.get("context") or ""))

        legacy = {
            "qq_groups": [q_url],
            "qq_group_meta": {
                q_url: {
                    "context": "欢迎加入 QQ 群 721669110：[一键加群]( k=Y92SCV1234567890AbCdEfGhIjKlMnOpQr",
                    "role": "general",
                    "status": "open",
                }
            },
            "business": {"logo_url": signed_logo},
        }
        merged = CT.merge_station_contact(legacy, {}, "2026-11-30T12:00:00Z")
        self.assertIsNotNone(merged)
        self.assertEqual((merged.get("business") or {}).get("logo_url"), "https://example-bucket.oss-cn-hongkong.aliyuncs.com/logo.png")
        ctx_after = ((merged.get("qq_group_meta") or {}).get(q_url) or {}).get("context") or ""
        self.assertNotIn("k=Y92SCV", ctx_after)

    def test_sub2api_settings_and_stripped_html_extractors(self) -> None:
        # 1. Sub2API public settings fields: registration_enabled, payment_enabled, landing_tutorial_url, api_base_url, custom_endpoints
        rec = CT.extract_contacts(
            {},
            status_obj={
                "system_name": "Sub2API",
                "registration_enabled": True,
                "payment_enabled": True,
                "contact_info": "QQ群：368511092",
                "landing_tutorial_url": "https://docs.onebool.com/guide",
                "api_base_url": "https://onebool.com",
                "custom_endpoints": [{"name": "API", "endpoint": "https://api.onebool.com/v1"}],
            },
            domain="1bool.com",
        )
        self.assertEqual(rec.get("qq_groups"), ["368511092"])
        self.assertEqual(rec.get("docs_urls"), ["https://docs.onebool.com/guide"])
        biz = rec.get("business") or {}
        self.assertIs(biz.get("register_enabled"), True)
        self.assertIn("online", biz.get("pay_methods") or [])
        self.assertEqual(biz.get("mirror_domains"), ["onebool.com", "api.onebool.com"])

        # 2. _strip_html_assets removes base64 blobs and <script> noise while preserving real contact text
        fake_html = (
            "<html><head><style>.wechat{color:red}</style>"
            "<script>var site_logo='data:image/jpeg;base64,/9j/4AAQwechatW61ZOML';</script></head>"
            "<body><img src='data:image/png;base64,wechatFakeBase64Token999'/>"
            "<p>DIRECT CONTACT · WECHAT / QQ 3043826886</p></body></html>"
        )
        cleaned_html = CT._strip_html_assets(fake_html)
        rec_h = CT.extract_contacts({"html": cleaned_html}, domain="demo.site")
        self.assertEqual(rec_h.get("qq_accounts"), ["3043826886"])
        self.assertNotIn("W61ZOML", str(rec_h.get("wechat") or ""))
        self.assertNotIn("wechatFakeBase64Token999", str(rec_h.get("wechat") or ""))


if __name__ == "__main__":
    unittest.main()
