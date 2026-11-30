import sys
import unittest
from pathlib import Path

sys.path.insert(0, str(Path(__file__).resolve().parent.parent / "tools"))
import contacts as CT  # noqa: E402
import build as B  # noqa: E402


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


if __name__ == "__main__":
    unittest.main()
