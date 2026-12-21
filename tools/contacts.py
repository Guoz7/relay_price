"""Read-only harvester & historical preserver for public relay station contact channels.

Extracts contact clues strictly from public endpoints (`/api/status`, `/api/notice`,
`/api/about`, `/api/home_page_content`, Sub2API `/api/v1/settings/public`, and cached
`data/raw/*.json.gz` snapshots) with ZERO authentication or CAPTCHA/WAF bypass, and
merges incrementally into `data/station-contacts.json` so historical contacts survive
future announcement clears or temporary downtime.

Usage:
  py -3.12 tools/contacts.py harvest --workers 96 --timeout 5 --deadline 240 --include-stage0
  py -3.12 tools/contacts.py export-csv
"""
from __future__ import annotations

import argparse
import base64
import csv
import gzip
import html as _html_mod
import json
import os
import re
import sys
import time
import urllib.parse
from concurrent.futures import as_completed
from pathlib import Path
from typing import Any

TOOLS = Path(__file__).resolve().parent
ROOT = TOOLS.parent
if str(TOOLS) not in sys.path:
    sys.path.insert(0, str(TOOLS))

import refresh as R  # noqa: E402

DATA = R.DATA
OPS_DIR = DATA / "ops"
CONTACTS_FILE = DATA / "station-contacts.json"
CONTACTS_CSV = OPS_DIR / "station-contacts.csv"

CONTACT_FIELDS: tuple[str, ...] = (
    "qq_groups",
    "qq_accounts",
    "qq_link_sharers",
    "telegram",
    "wechat",
    "discord",
    "emails",
    "docs_urls",
    "support_urls",
    "shop_urls",
)

_HTML_TAG_RE = re.compile(r"<[^>]+>")
_SCRIPT_STYLE_RE = re.compile(r"<(?:script|style)\b[^>]*>.*?</(?:script|style)>", re.I | re.S)
_HREF_URL_RE = re.compile(r"""(?:href|src)\s*=\s*["'](https?://[^"'\s<>\\]+|mailto:[^"'\s<>]+)["']""", re.I)
_HTTP_URL_RE = re.compile(r"https?://[^\s<>\"'\]\)`\\]+", re.I)
_EMAIL_RE = re.compile(r"(?<![A-Za-z0-9._%+-])([A-Za-z0-9._%+-]{2,64}@[A-Za-z0-9.-]{2,64}\.[A-Za-z]{2,12})(?![A-Za-z0-9._%+-])")

_GRP_MOD = r"(?:售后|交流|聊天|通知|禁言通知|禁言|公告|消息|播报|客服|官方|用户|粉丝|反馈|技术|VIP|付费|充值|客户|老客|内部|专属|代理|备用|备|新|总|大|公益|吹水|讨论|福利|酒馆|体验|测|主|专)"
_ORD_TOK = r"(?:[1-9]\d?(?!\d)|[一二三四五六七八九十两]{1,3}|[①②③④⑤⑥⑦⑧⑨⑩])"

_QQ_GRP_HEAD_RE = re.compile(
    rf"(?P<anchor>"
    rf"(?:QQ|Q|扣扣|企鹅)\s*(?:{_ORD_TOK}\s*)?(?:{_GRP_MOD}\s*)*(?:{_ORD_TOK}\s*)?(?:{_GRP_MOD}\s*)*群"
    rf"|(?:{_GRP_MOD}+\s*)+(?:QQ|Q|扣扣)?\s*(?:{_ORD_TOK}\s*)?群"
    rf"|(?<![\dA-Za-z]){_ORD_TOK}\s*群"
    rf"|(?:加群|进群|群号|群组|群聊)"
    rf")"
    rf"(?:群?号|组|聊)?"
    rf"(?:\s*(?:{_ORD_TOK}|\(\d{{1,2}}\)|（\d{{1,2}}）))?"
    rf"(?P<gap>(?:(?!已满|满员|满人|满啦|满群)[^,，。；;\n\d]){{0,22}}?)"
    rf"(?<!\d)(?P<num>[1-9][0-9]{{5,10}})(?!\d)",
    re.I,
)
_QQ_GRP_REV_RE = re.compile(
    rf"(?<![\d.A-Za-z])(?P<num>[1-9][0-9]{{5,10}})(?![\d.])"
    rf"(?P<gap>\s*(?:（[^）\n]{{0,24}}）|\([^)\n]{{0,24}}\))?\s*(?:[·\-\s]*)"
    rf"(?:(?:QQ|Q|扣扣)\s*)?(?:{_ORD_TOK}\s*)?(?:{_GRP_MOD}\s*)*群(?:号|组|聊)?)",
    re.I,
)
_QQ_GRP_CHAIN_RE = re.compile(
    r"^\s*(?P<prev_note>(?:（[^）\n]{0,48}）|\([^)\n]{0,48}\))?)"
    r"\s*(?P<sep>[、,，/|｜或和与]+|\s+)"
    r"\s*(?P<next_note>(?:（[^）\n]{0,30}）|\([^)\n]{0,30}\))?)"
    r"\s*(?!(?:QQ|Q|扣扣)?\s*(?:客服|站长|群主|管理员|管理|联系|售后|商务|微|VX|TG|Tel|邮箱))"
    r"(?P<num>[1-9][0-9]{5,10})(?!\d)",
    re.I,
)
_PERSONAL_ROLE_GAP_RE = re.compile(
    r"(?:群主|管理员|管理|站长|私聊|老板|找我|客服\s*(?:QQ|Q|号)|联系\s*(?:QQ|Q|号)|售后\s*(?:QQ|Q|号)|商务\s*(?:QQ|Q|号))[:：\s]*$",
    re.I,
)
_QQ_GROUP_URL_RE = re.compile(r"https?://(?:qm|qun|jq)\.qq\.com/[^\s<>\"'\]\)\\]+", re.I)

_QQ_ACCT_HEAD_RE = re.compile(
    r"(?P<anchor>"
    r"(?:客服|联系|站长|商务|售后|管理(?:员)?|群主|私聊)\s*(?:QQ|Q|扣扣|企鹅|号)"
    r"|联系\s*群主|加?企鹅(?:客服)?|企鹅|🐧"
    r"|微信\s*/\s*(?:QQ|Q)|(?:QQ|Q)\s*/\s*微信"
    r"|(?<![A-Za-z])(?:QQ|Q)(?=\s*[:：#\-]*\s*[1-9][0-9]{4,10})(?!\s*(?:群|售后|交流|通知|聊天|技术|VIP|付费|充值|官方|用户|[1-9一二三四五六七八九十①-⑩]\s*群))"
    r")"
    r"(?P<gap>[^,，。；;\n\d]{0,16}?)"
    r"(?<!\d)(?P<num>[1-9][0-9]{4,10})(?!\d)",
    re.I,
)
_QQ_ACCT_CHAIN_RE = re.compile(r"^\s*[、,，/|｜或和]\s*([1-9][0-9]{4,10})(?!\d)")
_QQ_WPA_URL_RE = re.compile(r"https?://wpa\.qq\.com/[^\s<>\"'\]\)\\]+", re.I)

_TG_URL_RE = re.compile(r"https?://(?:t\.me|telegram\.me|telegram\.dog)/([A-Za-z0-9_+/\-]{3,64})", re.I)
_TG_SKIP_PATHS = frozenset({
    "share", "share/url", "proxy", "socks", "iv", "addstickers", "setlanguage", "joinchat",
    "gmail", "qq", "outlook", "hotmail", "icloud", "proton", "protonmail", "yahoo",
    "foxmail", "sina", "live", "msn",
})
_TG_HANDLE_CTX_RE = re.compile(
    r"(?:TG|Telegram|电报|纸飞机|官方频道|客服|群组)[^\n@]{0,24}(?<![A-Za-z0-9._%+-])@([A-Za-z][A-Za-z0-9_]{3,31})(?!\.[A-Za-z]{2,})\b",
    re.I,
)

_WECHAT_KF_RE = re.compile(r"https?://work\.weixin\.qq\.com/kfid/[A-Za-z0-9_-]+", re.I)
_WECHAT_QR_URL_RE = re.compile(
    r"https?://(?:u\.wechat\.com/|weixin\.qq\.com/(?:r/mp/|r/|g/|q/)|work\.weixin\.qq\.com/(?:kfid|ct|u|ca)/)[A-Za-z0-9_\-+=]{6,}",
    re.I,
)
_WECHAT_ID_RE = re.compile(
    r"(?:微信(?:客服|号)?|WeChat|VX|vx|V信|公众号)[^A-Za-z0-9\n]{0,10}[:：\s]*([A-Za-z][A-Za-z0-9_-]{4,29})\b",
    re.I,
)
_WECHAT_STOP = frozenset({
    "http", "https", "work", "weixin", "wechat", "image", "qrcode", "admin",
    "false", "true", "null", "none", "undefined", "support", "contact", "group",
    "apple", "stripe", "alipay", "paypal", "usdt", "visa", "mastercard", "reply",
    "online", "telegram", "discord", "email", "github", "google", "linux", "codex",
    "claude", "openai", "gemini", "deepseek", "chatgpt", "credit", "payment", "pay",
    "invoice", "refund", "trial", "bonus", "channel", "token", "quota", "models",
    "model", "status", "docs", "login", "register", "click", "here", "scan",
    "order", "price",
})

_DISCORD_URL_RE = re.compile(r"https?://(?:discord\.gg|discord\.com/invite)/[A-Za-z0-9-]+", re.I)

_DOCS_HOST_RE = re.compile(r"(?:feishu\.cn|larksuite\.com|yuque\.com|notion\.so|notion\.site|gitbook\.io|docs\.|doc\.|wiki\.)", re.I)
_SUPPORT_URL_RE = re.compile(
    r"(?:work\.weixin\.qq\.com/kfid/|linux\.do/|github\.com/|tawk\.to|crisp\.chat|meiqia\.|chatwoot|intercom\.|zendesk\.|jinshuju\.|wjx\.cn|qm\.qq\.com|qun\.qq\.com|wpa\.qq\.com)",
    re.I,
)
_SHOP_ANCHOR_RE = re.compile(r"(?:发卡|购买|购卡|买卡|小店|店铺|商城|充值|兑换码购买|自助下单|购买地址|购买链接)[^\n]{0,40}(https?://[^\s<>\"'\]\)\\]+)", re.I)

_DATE_NUM_RE = re.compile(r"^(?:19|20)\d{6}$")
_MOBILE_NUM_RE = re.compile(r"^1[3-9]\d{9}$")
_BAD_DUMMY_NUMS = frozenset({"12345", "123456", "1234567", "12345678", "123456789"})
_EMAIL_BAD_HOSTS = frozenset({
    "example.com", "example.org", "example.net", "test.com", "domain.com",
    "yourdomain.com", "email.com", "sentry.io", "w3.org", "localhost",
})
_EMAIL_BAD_LOCALS = frozenset({"noreply", "no-reply", "donotreply", "example", "test", "yourname", "username"})
_EMAIL_BAD_SUFFIX = re.compile(r"\.(?:png|jpg|jpeg|gif|svg|webp|ico|css|js)$", re.I)
_SECRET_TOKEN_RE = re.compile(
    r"(?<![A-Za-z0-9_-])(?:sk-[A-Za-z0-9_-]{16,}|gh[pousr]_[A-Za-z0-9]{20,}|AIza[0-9A-Za-z_-]{20,}|xox[baprs]-[0-9A-Za-z-]{16,}|LTAI[0-9A-Za-z]{16,}|(?:AKIA|ASIA)[0-9A-Z]{16})"
)
_SIGNED_QUERY_RE = re.compile(
    r"(?:^|&)(?:OSSAccessKeyId|Signature|X-Amz-Credential|X-Amz-Signature|q-ak|q-signature|security-token)=|LTAI[0-9A-Za-z]{16,}",
    re.I,
)
_CTX_URL_FRAG_RE = re.compile(
    r"https?://[^\s<>\"'\)\]]+|(?:^|[\s?&(\[])(?:k|authKey|busi_data|Signature|OSSAccessKeyId|Expires|jump_from)=[^\s<>\"'\)\]]+",
    re.I,
)


def _scrub_secrets(text: str) -> str:
    cleaned = _SECRET_TOKEN_RE.sub("[redacted]", str(text or "")).strip()
    return "" if cleaned == "[redacted]" else cleaned


def _clean_context_snippet(ctx: str) -> str:
    s = _CTX_URL_FRAG_RE.sub(" ", str(ctx or ""))
    s = re.sub(r"\(\s*$", "", re.sub(r"\s+", " ", s).strip()).strip()
    return _scrub_secrets(s)


_CONTACT_LINE_RE = re.compile(
    r"(?:QQ|Q群|加群|进群|群号|微信|VX|WeChat|Telegram|TG|电报|Discord|工单|客服|售后|联系|发卡|邮箱|@qq\.com|@gmail\.com|t\.me/)",
    re.I,
)
_NON_HTTP_LINK_RE = re.compile(r"^(?:javascript:|data:|mailto:|cherrystudio://|aionui://)", re.I)
_QQ_EMAIL_NUM_RE = re.compile(r"^([1-9][0-9]{4,10})@qq\.com$", re.I)
_TIER_SORT_ORDER = {
    "stage1_public": 0,
    "stage0_401_login": 1,
    "stage0_sub2api": 2,
    "stage0_api_gateway": 3,
    "stage0_waf_403": 4,
}

_STATUS_FULL_RE = re.compile(r"已满|满员|满人|满啦|满群|人数已满|已停用|已废弃|已封|暂停加群")
_STATUS_NEAR_FULL_RE = re.compile(r"快满|将满|接近满")
_STATUS_OPEN_RE = re.compile(
    r"可加|未满|推荐|新群|新建|欢迎进|欢迎加|进\s*(?:[2-9]|[一二三四五六七八九十两])\s*群|已升级|永不失联|开放加入"
)
_ROLE_NOTICE_RE = re.compile(r"禁言|(?:通知|公告|消息|播报)\s*(?:[1-9]\d?(?!\d)|[一二三四五六七八九十①-⑩]{1,2})?\s*群")
_ROLE_VIP_RE = re.compile(r"VIP|付费|(?:充值|老客|内部|专属|代理|大客户|企业)\s*(?:[1-9]\d?(?!\d)|[一二三四五六七八九十①-⑩]{1,2})?\s*群|充值用户|下游|满\s*\d+.*?(?:进群|加群|拉群|VIP)", re.I)
_ROLE_SUPPORT_RE = re.compile(r"售后|客服|技术|反馈|工单|答疑|专群")
_ROLE_CHAT_RE = re.compile(r"聊天|交流|吹水|讨论|用户群|粉丝|福利|公益|酒馆|潜水")

_CN_DIGIT = {"一": 1, "二": 2, "两": 2, "三": 3, "四": 4, "五": 5, "六": 6, "七": 7, "八": 8, "九": 9, "十": 10}
_CIRCLED_DIGIT = {c: i for i, c in enumerate("①②③④⑤⑥⑦⑧⑨⑩", 1)}
_SEQ_PAREN_RE = re.compile(r"(?:\(|（)\s*([1-9]\d?)\s*(?:\)|）)")
_SEQ_QUN_RE = re.compile(r"([1-9]\d?|[一二三四五六七八九十两]{1,3}|[①②③④⑤⑥⑦⑧⑨⑩])\s*群")
_SEQ_AFTER_QUN_RE = re.compile(r"群\s*([1-9]\d?)(?!\d|[0-9]{4})")

_LOOPBACK_HOSTS = frozenset({"localhost", "0.0.0.0", "127.0.0.1", "example.com", "example.org", "example.net", "yourdomain.com"})
_SHOP_BAD_HOSTS = ("bilibili.com", "youtube.com", "youtu.be", "newapi.pro", "docs.qq.com", "feishu.cn", "larksuite.com", "yuque.com", "notion.so")
_SHOP_BAD_PATHS = ("github.com/quantumnous", "github.com/songquanpeng")
_MD_IMG_RE = re.compile(r"!\[([^\]]{0,80})\]\(\s*(https?://[^)\s<>\"'\\]+)\s*\)", re.I)
_HTML_IMG_RE = re.compile(r"<img\b[^>]*>", re.I)
_ATTR_SRC_RE = re.compile(r"""\bsrc\s*=\s*["'](https?://[^"'\s<>\\]+)["']""", re.I)
_ATTR_ALT_RE = re.compile(r"""\balt\s*=\s*["']([^"']{0,100})["']""", re.I)
_IMG_EXT_URL_RE = re.compile(r"https?://[^\s<>\"'\]\)\\]+\.(?:png|jpg|jpeg|webp)(?:\?[^\s<>\"'\]\)\\]*)?", re.I)
_QR_CTX_RE = re.compile(r"qr|qrcode|二维码|群|微信|wx|wechat|qq|kefu|客服|扫码|加群|contact|扫码加", re.I)
_QR_SKIP_RE = re.compile(r"(?:^|/)(?:favicon[^/]*|logo[^/]*|icon[^/]*|avatar[^/]*|emoji[^/]*|banner[^/]*|bg[^/]*|cover[^/]*)\.(?:png|jpg|jpeg|webp)", re.I)
_ICP_RE = re.compile(r"([京津沪渝冀豫云辽黑湘皖鲁新苏浙赣鄂桂甘晋蒙陕吉闽贵粤青藏川宁琼]ICP备\d{6,10}号(?:-\d+)?)")
_TOPUP_RATE_RES = (
    re.compile(r"(\d+(?:\.\d+)?)\s*(?:元|块|r|rmb|cny)?\s*(?:=|＝|兑换|充|买|等于|/)\s*1\s*(?:美[元金]|刀|\$|usd)", re.I),
    re.compile(r"(?:1|每)\s*(?:美[元金]|刀|\$|usd)\s*(?:=|＝|按|需|约|换)?\s*(\d+(?:\.\d+)?)\s*(?:元|块|rmb|cny)", re.I),
    re.compile(r"充值(?:比例|汇率)[^\d\n]{0,8}(\d+(?:\.\d+)?)\s*(?:元|r|rmb)?\s*[:：=＝/]\s*1\b", re.I),
)
_QUOTA_EXPIRY_DAYS_RE = re.compile(r"(?:额度|余额|账号|积分)[^\n\d]{0,10}有效期[^\d\n]{0,4}(\d{1,4})\s*天")
_QUOTA_EXPIRY_NEVER_RE = re.compile(r"永久有效|永不过期|不过期|长期有效|不限时|不限时间")
_REFUND_NO_RE = re.compile(r"概不退款|不支持退款|不予退款|不退款|一经售出不退|充值不退|恕不退款")
_REFUND_YES_RE = re.compile(r"随时可退|支持退款|无理由退|按比例退|全额退|余额可退|可退余额")
_REFUND_COND_RE = re.compile(r"联系客服退款|退款规则|退款请联系|退款需|核查退款")
_INVOICE_RE = re.compile(r"可开发票|支持开票|开发票|开具[^\n]{0,4}发票|电子发票|增值税|企业对公|对公合作|生成\s*invoice", re.I)
_AGENCY_RE = re.compile(r"招代理|诚招代理|招分站|分站长|渠道对接|欢迎[^\n]{0,10}下游|同业批发|大量批发")
_GENERIC_LOGO_TAILS = frozenset({"/logo.png", "/logo.svg", "/logo.jpg", "/favicon.ico", "/favicon.png", "/favicon.svg"})


def load_contacts(data_dir: Path | None = None) -> dict[str, dict[str, Any]]:
    """Safely load preserved station contacts keyed by normalized domain."""
    p = (data_dir or DATA) / "station-contacts.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        sts = doc.get("stations") if isinstance(doc, dict) else None
        return sts if isinstance(sts, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _clean_url(raw: Any) -> str | None:
    s = str(raw or "").strip()
    if not s or _NON_HTTP_LINK_RE.match(s) or "{" in s or "}" in s:
        return None
    s = re.split(r"\\[nrt]|[\r\n]", s, 1)[0]
    s = re.split(r"[^\x21-\x7e]", s, 1)[0]
    if "(" in s and s.count("(") > s.count(")"):
        s = s.split("(", 1)[0]
    s = s.rstrip(".,;:!?\"'）】》>\\")
    if not re.match(r"^https?://", s, re.I):
        return None
    try:
        parts = urllib.parse.urlsplit(s)
    except ValueError:
        return None
    host = (parts.hostname or "").lower().strip(".")
    if not host or "." not in host:
        return None
    if host in _LOOPBACK_HOSTS or host.startswith(("127.", "10.", "192.168.")) or re.match(r"^172\.(?:1[6-9]|2\d|3[01])\.", host):
        return None
    query = "" if _SIGNED_QUERY_RE.search(parts.query or "") else parts.query
    return urllib.parse.urlunsplit((parts.scheme.lower(), parts.netloc.lower(), parts.path, query, ""))


def _is_valid_shop_url(u: str | None) -> bool:
    if not u:
        return False
    try:
        p = urllib.parse.urlsplit(u)
    except ValueError:
        return False
    h = (p.hostname or "").lower()
    if any(h == bh or h.endswith("." + bh) for bh in _SHOP_BAD_HOSTS):
        return False
    hp = (h + (p.path or "")).lower()
    if any(hp.startswith(pre) for pre in _SHOP_BAD_PATHS):
        return False
    return True


def _extract_qr_urls(raw_txt: str, plain: str) -> list[str]:
    candidates: list[tuple[str, str]] = []
    for alt, u_raw in _MD_IMG_RE.findall(raw_txt or ""):
        u = _clean_url(u_raw)
        if u:
            candidates.append((u, alt))
    for tag in _HTML_IMG_RE.findall(raw_txt or ""):
        m_src = _ATTR_SRC_RE.search(tag)
        if not m_src:
            continue
        u = _clean_url(m_src.group(1))
        if u:
            m_alt = _ATTR_ALT_RE.search(tag)
            candidates.append((u, m_alt.group(1) if m_alt else ""))
    for u_raw in _IMG_EXT_URL_RE.findall(raw_txt or ""):
        u = _clean_url(u_raw)
        if not u:
            continue
        ctx = ""
        for ln in plain.splitlines():
            if u[:28] in ln or urllib.parse.urlsplit(u).path.rsplit("/", 1)[-1] in ln:
                ctx = ln
                break
        candidates.append((u, ctx))

    out: list[str] = []
    for u, ctx in candidates:
        path_l = urllib.parse.urlsplit(u).path.lower()
        if not re.search(r"\.(?:png|jpg|jpeg|webp)$", path_l):
            continue
        if _QR_SKIP_RE.search(path_l):
            continue
        if _QR_CTX_RE.search(f"{u} {ctx}"):
            out.append(u)
    return _uniq(out, cap=6)


def _extract_business_profile(
    st: dict[str, Any],
    frags: list[tuple[str, str]],
    shop_urls: list[str],
    domain: str = "",
) -> dict[str, Any]:
    """Extract normalized transaction, policy, plan, mirror, and operator metadata."""
    plain_all = "\n".join(_html_to_text_with_links(raw)[0] for _, raw in frags if raw)
    biz: dict[str, Any] = {}

    def _text_mentions_pay(pattern: str, text: str, *, reject_external_alt: bool = False) -> bool:
        for m in re.finditer(pattern, text, re.I):
            start = max(0, m.start() - 60)
            end = min(len(text), m.end() + 80)
            pre = text[max(0, m.start() - 24):m.start()]
            ctx = text[start:end]
            if re.search(r"(?:不支持|暂不支持|暂停|关闭|取消|禁止|无法使用|no\s+|not\s+support\w*|without\s+|disable\w*)\s*$", pre, re.I):
                continue
            if reject_external_alt and re.search(
                r"(?:alternative\s+payment|creem\.io/stores|manual(?:ly)?\s+confirm|第三方代充|联系客服代充)",
                ctx,
                re.I,
            ):
                continue
            return True
        return False

    pay: list[str] = []
    for pm in (st.get("payment_methods") or []):
        s = str(pm or "").strip()
        if s and s not in pay:
            pay.append(s)
    if st.get("AlipayFaceToFaceEnabled") is True or _text_mentions_pay(r"支付宝|\balipay\b|\bzfb\b", plain_all, reject_external_alt=True):
        if "alipay" not in pay:
            pay.append("alipay")
    if _text_mentions_pay(r"微信支付|微信充值|微信付款|\bwxpay\b", plain_all, reject_external_alt=True):
        if "wechat_pay" not in pay:
            pay.append("wechat_pay")
    if st.get("enable_stripe_topup") is True or st.get("stripe_enabled") is True or _text_mentions_pay(r"\bstripe\b", plain_all):
        if "stripe" not in pay:
            pay.append("stripe")
    if st.get("customUsdtRate") or _text_mentions_pay(r"\busdt\b|trc20|erc20|加密货币", plain_all):
        if "usdt" not in pay:
            pay.append("usdt")
    if st.get("customPayPalUsdRate") or st.get("PayPalMinimumFee") or _text_mentions_pay(r"\bpaypal\b", plain_all):
        if "paypal" not in pay:
            pay.append("paypal")
    if st.get("payment_enabled") is True and "online" not in pay:
        pay.append("online")
    if shop_urls or re.search(r"发卡网|发卡小店|发卡平台|自助发卡|云猫|独角数卡|ldxp|catfk|wzyp|creem\.io/stores", plain_all, re.I):
        if "card_shop" not in pay:
            pay.append("card_shop")
    if re.search(r"易支付|\bepay\b|码支付", plain_all, re.I):
        if "epay" not in pay:
            pay.append("epay")
    if re.search(r"对公转账|银行转账|公户|对公打款", plain_all):
        if "bank_transfer" not in pay:
            pay.append("bank_transfer")
    if pay:
        biz["pay_methods"] = _uniq(pay, cap=10)

    if _REFUND_NO_RE.search(plain_all):
        biz["refund_policy"] = "non_refundable"
    elif _REFUND_YES_RE.search(plain_all):
        biz["refund_policy"] = "refundable"
    elif _REFUND_COND_RE.search(plain_all):
        biz["refund_policy"] = "conditional"

    qed = st.get("QuotaExpireDays", st.get("quota_expire_days"))
    qe_enabled = st.get("QuotaExpireEnabled", st.get("quota_expire_enabled"))
    if isinstance(qed, int) and not isinstance(qed, bool) and qed > 0 and qe_enabled is not False:
        biz["quota_expiry"] = f"expires_{qed}d"
    elif m_exp := _QUOTA_EXPIRY_DAYS_RE.search(plain_all):
        days = int(m_exp.group(1))
        if 1 <= days <= 3650:
            biz["quota_expiry"] = f"expires_{days}d"
    elif _QUOTA_EXPIRY_NEVER_RE.search(plain_all):
        biz["quota_expiry"] = "never"

    if _INVOICE_RE.search(plain_all):
        biz["invoice_supported"] = True

    plans: list[str] = []
    for key, rx in (
        ("daily_card", r"日卡"),
        ("weekly_card", r"周卡"),
        ("monthly_card", r"月卡|包月"),
        ("codex_plan", r"codex[^\n]{0,18}(?:套餐|周卡|月卡|包月|订阅|日卡)|(?:套餐|周卡|月卡|包月|订阅|日卡)[^\n]{0,18}codex"),
        ("claude_code_plan", r"claude\s*code[^\n]{0,18}(?:套餐|周卡|月卡|包月|订阅|日卡)|(?:套餐|周卡|月卡|包月|订阅|日卡)[^\n]{0,18}claude\s*code"),
        ("subscription", r"订阅套餐|包月套餐|包年套餐"),
    ):
        if re.search(rx, plain_all, re.I):
            plans.append(key)
    if plans:
        biz["plans"] = _uniq(plans, cap=8)

    trials: list[str] = []
    if (isinstance(st.get("quota_for_new_user"), (int, float)) and not isinstance(st.get("quota_for_new_user"), bool) and st["quota_for_new_user"] > 0) or re.search(
        r"(?:新用户|注册|新客)[^\n]{0,12}(?:送|赠|免费领|体验金|体验额度)|注册即赠", plain_all
    ):
        trials.append("signup_bonus")
    if st.get("checkin_enabled") is True or st.get("CheckinEnabled") is True or re.search(r"每日签到|签到领", plain_all):
        trials.append("checkin")
    if re.search(r"(?:进群|加群)[^\n]{0,18}(?:兑换码|领|送|抽奖|测试额度)", plain_all):
        trials.append("group_redeem")
    if re.search(r"抽奖", plain_all):
        trials.append("lottery")
    if trials:
        biz["trial_offer"] = _uniq(trials, cap=6)

    if _AGENCY_RE.search(plain_all):
        biz["agency_wholesale"] = True

    ann_dates: list[str] = []
    if isinstance(st.get("last_announcement_at"), str) and re.match(r"^20[2-3]\d-\d{2}-\d{2}$", st["last_announcement_at"].strip()):
        ann_dates.append(st["last_announcement_at"].strip())
    if isinstance(st.get("announcements"), list):
        for it in st["announcements"]:
            if not isinstance(it, dict):
                continue
            pd = str(it.get("publishDate") or it.get("publish_date") or "").strip()
            m_d = re.match(r"^(20[2-3]\d-\d{2}-\d{2})(?:$|[^0-9])", pd)
            if m_d and "2020-01-01" <= m_d.group(1) <= "2030-12-31":
                ann_dates.append(m_d.group(1))
    if ann_dates:
        biz["last_announcement_at"] = max(ann_dates)

    for rk in ("register_enabled", "RegisterEnabled", "registration_enabled", "password_register_enabled", "PasswordRegisterEnabled"):
        if isinstance(st.get(rk), bool):
            biz["register_enabled"] = st[rk]
            break

    if st.get("self_use_mode_enabled") is True:
        biz["self_use_or_demo"] = "self_use"
    elif st.get("demo_site_enabled") is True:
        biz["self_use_or_demo"] = "demo"

    if m_icp := _ICP_RE.search(plain_all):
        biz["icp_no"] = m_icp.group(1)

    mirrors: list[str] = []
    own_dom = (domain or "").strip().lower()
    for route_key in ("api_info", "api_routes"):
        if isinstance(st.get(route_key), list):
            for it in st[route_key]:
                if not isinstance(it, dict):
                    continue
                cu = _clean_url(it.get("url"))
                if cu:
                    h = (urllib.parse.urlsplit(cu).hostname or "").lower()
                    if h and h != own_dom:
                        mirrors.append(h)
    if st.get("server_address"):
        su = _clean_url(st.get("server_address"))
        if su:
            sh = (urllib.parse.urlsplit(su).hostname or "").lower()
            if sh and sh != own_dom:
                mirrors.append(sh)
    if st.get("api_base_url"):
        au = _clean_url(st.get("api_base_url"))
        if au:
            ah = (urllib.parse.urlsplit(au).hostname or "").lower()
            if ah and ah != own_dom:
                mirrors.append(ah)
    if isinstance(st.get("custom_endpoints"), list):
        for ep in st["custom_endpoints"][:12]:
            if isinstance(ep, dict):
                eu = _clean_url(ep.get("endpoint") or ep.get("url"))
                if eu:
                    eh = (urllib.parse.urlsplit(eu).hostname or "").lower()
                    if eh and eh != own_dom:
                        mirrors.append(eh)
    if mirrors:
        biz["mirror_domains"] = _uniq(mirrors, cap=8)

    logo_u = _clean_url(st.get("logo"))
    if logo_u and "newapi.pro" not in urllib.parse.urlsplit(logo_u).netloc.lower():
        biz["logo_url"] = logo_u

    sp_u = _clean_url(st.get("StatusPageUrl") or st.get("status_page_url"))
    if sp_u:
        biz["status_page_url"] = sp_u

    for rx in _TOPUP_RATE_RES:
        m_rt = rx.search(plain_all)
        if m_rt:
            try:
                val = float(m_rt.group(1))
                if 0.05 <= val <= 20.0:
                    biz["claimed_topup_rate_cny"] = round(val, 4)
                    break
            except ValueError:
                pass

    return biz


def _decode_qun_busi_data(url: str) -> tuple[str | None, str | None]:
    """Decode `groupCode` and sharer `uin` from qun.qq.com universal-share URLs."""
    if "busi_data=" not in str(url or ""):
        return None, None
    try:
        qs = urllib.parse.parse_qs(urllib.parse.urlsplit(str(url)).query)
        raw_b = (qs.get("busi_data") or [""])[0].strip()
        if not raw_b:
            return None, None
        pad = "=" * ((4 - len(raw_b) % 4) % 4)
        obj = json.loads(base64.b64decode(raw_b + pad).decode("utf-8", errors="ignore"))
        if not isinstance(obj, dict):
            return None, None
        gcode = str(obj.get("groupCode") or "").strip()
        uin = str(obj.get("uin") or "").strip()
        valid_g = gcode if re.fullmatch(r"[1-9][0-9]{5,10}", gcode) and _valid_qq_num(gcode) else None
        valid_u = uin if re.fullmatch(r"[1-9][0-9]{4,10}", uin) and _valid_qq_num(uin) else None
        return valid_g, valid_u
    except Exception:  # noqa: BLE001
        return None, None


def _parse_cn_seq(tok: str) -> int | None:
    s = str(tok or "").strip()
    if not s:
        return None
    if s in _CIRCLED_DIGIT:
        return _CIRCLED_DIGIT[s]
    if s.isdigit():
        n = int(s)
        return n if 1 <= n <= 30 else None
    if s == "十":
        return 10
    if len(s) == 2 and s[0] == "十" and s[1] in _CN_DIGIT:
        return 10 + _CN_DIGIT[s[1]]
    if len(s) == 2 and s[1] == "十" and s[0] in _CN_DIGIT:
        return _CN_DIGIT[s[0]] * 10
    if len(s) == 1 and s in _CN_DIGIT:
        return _CN_DIGIT[s]
    return None


def _classify_qq_group(prefix: str, suffix: str, line: str) -> dict[str, Any]:
    """Infer status (open/full/nearly_full/unknown), role, ordinal seq and short context."""
    # Trim prefix at clause / chained-item boundary so prior group's "1群已满" never taints the next item
    clause_prefix = re.split(r"[,，、。；;|!！\n\)]|）", prefix)[-1]
    pre_s = clause_prefix[-36:]
    suf_s = re.split(r"[|\n]", suffix, 1)[0][:36]
    tail_pre = re.split(r"进|加|欢迎|新", pre_s)[-1][-14:]

    has_positive_self = bool(re.search(r"(?:未满|推荐|新群|永不失联)", suf_s))
    is_full = bool((_STATUS_FULL_RE.search(suf_s) or _STATUS_FULL_RE.search(tail_pre)) and not has_positive_self)

    status = "unknown"
    if is_full:
        status = "full"
    elif _STATUS_NEAR_FULL_RE.search(suf_s) or _STATUS_NEAR_FULL_RE.search(tail_pre):
        status = "nearly_full"
    elif _STATUS_OPEN_RE.search(suf_s) or _STATUS_OPEN_RE.search(pre_s):
        status = "open"

    local_ctx = f"{pre_s} {suf_s}"
    role = "general"
    if _ROLE_NOTICE_RE.search(local_ctx):
        role = "notice"
    elif _ROLE_VIP_RE.search(local_ctx):
        role = "vip_paid"
    elif _ROLE_SUPPORT_RE.search(local_ctx):
        role = "support"
    elif _ROLE_CHAT_RE.search(local_ctx):
        role = "chat"

    seq: int | None = None
    for rx in (_SEQ_QUN_RE, _SEQ_AFTER_QUN_RE, _SEQ_PAREN_RE):
        ms = list(rx.finditer(pre_s))
        if ms:
            seq = _parse_cn_seq(ms[-1].group(1))
            if seq is not None:
                break
    if seq is None:
        m_suf = _SEQ_QUN_RE.search(suf_s)
        if m_suf and not re.search(r"已满|满员", suf_s[:m_suf.start()]):
            # Only treat suffix seq when it isn't "（1群已满，进2群）" pointing away to 2群
            pass

    snippet = re.sub(r"\s+", " ", f"{pre_s.strip()} {suf_s.strip()}").strip()
    if len(snippet) > 80:
        snippet = snippet[:79] + "…"
    out: dict[str, Any] = {"status": status, "role": role}
    if seq is not None:
        out["seq"] = seq
    if snippet:
        out["context"] = snippet
    return out


def _meta_rank_tuple(meta: dict[str, Any]) -> tuple[int, int, int]:
    st = str(meta.get("status") or "unknown")
    st_w = {"open": 3, "unknown": 2, "nearly_full": 1, "full": 0}.get(st, 2)
    rl = str(meta.get("role") or "general")
    rl_w = {"support": 4, "chat": 3, "general": 2, "notice": 1, "vip_paid": 0}.get(rl, 2)
    seq = int(meta.get("seq") or 0)
    return (st_w, rl_w, seq)


def pick_recommended_qq_groups(rec: dict[str, Any]) -> dict[str, list[str]]:
    """Split a station's qq_groups into recommended primary, notice, vip_paid, and full buckets."""
    groups = [str(g).strip() for g in (rec.get("qq_groups") or []) if str(g).strip()]
    meta_map = rec.get("qq_group_meta") if isinstance(rec.get("qq_group_meta"), dict) else {}
    full: list[str] = []
    notice: list[str] = []
    vip_paid: list[str] = []
    candidates: list[tuple[tuple[int, int, int, int, int], str]] = []

    for idx, g in enumerate(groups):
        m = meta_map.get(g) if isinstance(meta_map.get(g), dict) else {}
        st = str(m.get("status") or "unknown")
        rl = str(m.get("role") or "general")
        if st == "full":
            full.append(g)
            continue
        if rl == "notice":
            notice.append(g)
            continue
        if rl == "vip_paid":
            vip_paid.append(g)
            continue
        is_num = 1 if not g.lower().startswith("http") else 0
        st_w, rl_w, seq = _meta_rank_tuple(m)
        candidates.append(((st_w, is_num, rl_w, seq, -idx), g))

    if not candidates and (notice or vip_paid):
        # Fallback if a site only has an open notice/vip group
        for idx, g in enumerate(notice + vip_paid):
            m = meta_map.get(g) if isinstance(meta_map.get(g), dict) else {}
            is_num = 1 if not g.lower().startswith("http") else 0
            st_w, rl_w, seq = _meta_rank_tuple(m)
            candidates.append(((st_w, is_num, rl_w, seq, -idx), g))

    candidates.sort(key=lambda x: x[0], reverse=True)
    # If all numeric candidates have known ordinals (>= 3), take top 2; otherwise keep top 2 best non-full
    seqs_present = [c[0][3] for c in candidates if c[0][3] > 0]
    rec_cap = 1 if (len(candidates) >= 3 and len(seqs_present) >= 2 and candidates[0][0][0] == 3) else 2
    recommended = [g for _, g in candidates[:rec_cap]]
    return {
        "recommended": recommended,
        "notice": notice,
        "vip_paid": vip_paid,
        "full": full,
        "all_ordered": recommended + [g for _, g in candidates[rec_cap:]] + [g for g in notice if g not in recommended] + [g for g in vip_paid if g not in recommended] + full,
    }


def sort_qq_groups_for_display(contact: dict[str, Any] | None) -> list[str]:
    """Order qq_groups for UI badge rendering: recommended/non-full first, omitting full when open exists."""
    if not isinstance(contact, dict) or not (contact.get("qq_groups") or []):
        return []
    split = pick_recommended_qq_groups(contact)
    non_full = [g for g in split["all_ordered"] if g not in set(split["full"])]
    return non_full or split["all_ordered"]


def _overlaps(span: tuple[int, int], spans: list[tuple[int, int]]) -> bool:
    a, b = span
    return any(not (b <= x or a >= y) for x, y in spans)


def _extract_qq_mentions(plain: str) -> tuple[list[str], list[str], dict[str, dict[str, Any]]]:
    """Context-aware extractor separating QQ groups vs personal QQ accounts with multi-group metadata."""
    qq_groups: list[str] = []
    qq_accounts: list[str] = []
    group_meta: dict[str, dict[str, Any]] = {}

    for raw_line in (plain or "").splitlines():
        line = raw_line.strip()
        if not line:
            continue
        masked = _HTTP_URL_RE.sub(lambda m: " " * len(m.group(0)), line)
        group_spans: list[tuple[int, int]] = []
        acct_spans: list[tuple[int, int]] = []

        def _add_group(num: str, n_start: int, n_end: int, suf_limit: int, default_role: str = "general") -> dict[str, Any] | None:
            if not _valid_qq_num(num):
                return None
            span = (n_start, n_end)
            group_spans.append(span)
            qq_groups.append(num)
            pre = masked[max(0, n_start - 48):n_start]
            suf = masked[n_end:min(len(masked), suf_limit)]
            cls = _classify_qq_group(pre, suf, masked)
            if cls.get("role") == "general" and default_role != "general":
                cls["role"] = default_role
            prev_m = group_meta.get(num)
            if prev_m is None or _meta_rank_tuple(cls) > _meta_rank_tuple(prev_m):
                group_meta[num] = cls
            return cls

        # 1. Forward group anchors + same-clause chained numbers (e.g. "售后Q群：111（已满）、222（推荐）")
        for m in _QQ_GRP_HEAD_RE.finditer(masked):
            num = m.group("num")
            n_start, n_end = m.start("num"), m.end("num")
            tail_context = masked[m.start("anchor"):n_start]
            if _PERSONAL_ROLE_GAP_RE.search(tail_context):
                if _valid_qq_num(num):
                    acct_spans.append((n_start, n_end))
                    qq_accounts.append(num)
                continue

            # Gather chained group numbers first so each item's suffix stops cleanly before next number
            chain_items: list[tuple[str, int, int]] = [(num, n_start, n_end)]
            pos = n_end
            while pos < len(masked):
                mc = _QQ_GRP_CHAIN_RE.match(masked[pos:])
                if not mc:
                    break
                c_start = pos + mc.start("num")
                c_end = pos + mc.end("num")
                chain_items.append((mc.group("num"), c_start, c_end))
                pos = c_end

            head_role = "general"
            for idx, (g_num, gs, ge) in enumerate(chain_items):
                suf_end = chain_items[idx + 1][1] if idx + 1 < len(chain_items) else min(len(masked), ge + 42)
                cls = _add_group(g_num, gs, ge, suf_end, default_role=head_role)
                if idx == 0 and cls:
                    head_role = str(cls.get("role") or "general")

        # 2. Reversed group mentions ("1084012604 QQ 群号 · 用户群")
        for m in _QQ_GRP_REV_RE.finditer(masked):
            ns, ne = m.start("num"), m.end("num")
            if _overlaps((ns, ne), group_spans) or _overlaps((ns, ne), acct_spans):
                continue
            pre_check = masked[max(0, ns - 16):ns]
            if _PERSONAL_ROLE_GAP_RE.search(pre_check):
                continue
            _add_group(m.group("num"), ns, ne, min(len(masked), m.end() + 28))

        # 3. Personal QQ anchors (skip anything already claimed as group span)
        for m in _QQ_ACCT_HEAD_RE.finditer(masked):
            ns, ne = m.start("num"), m.end("num")
            if _overlaps((ns, ne), group_spans):
                continue
            num = m.group("num")
            if _valid_qq_num(num):
                acct_spans.append((ns, ne))
                qq_accounts.append(num)
            pos = ne
            while pos < len(masked):
                mc = _QQ_ACCT_CHAIN_RE.match(masked[pos:])
                if not mc:
                    break
                cs, ce = pos + mc.start(1), pos + mc.end(1)
                if _overlaps((cs, ce), group_spans):
                    break
                if _valid_qq_num(mc.group(1)):
                    acct_spans.append((cs, ce))
                    qq_accounts.append(mc.group(1))
                pos = ce

    return qq_groups, qq_accounts, group_meta


def _html_to_text_with_links(raw: str) -> tuple[str, list[str]]:
    urls = [u for u in _HREF_URL_RE.findall(raw or "")]
    cleaned = _SCRIPT_STYLE_RE.sub(" ", raw or "")
    cleaned = re.sub(r"<(?:br|p|div|li|tr|h[1-6])\b[^>]*>", "\n", cleaned, flags=re.I)
    cleaned = _HTML_TAG_RE.sub(" ", cleaned)
    plain = _html_mod.unescape(cleaned)
    urls.extend(_HTTP_URL_RE.findall(plain))
    return plain, urls


def _collect_text_fragments(val: Any, out: list[str], depth: int = 0) -> None:
    if depth > 4 or val is None:
        return
    if isinstance(val, str):
        s = val.strip()
        if s and not s.lstrip().lower().startswith("<svg"):
            out.append(s)
        return
    if isinstance(val, dict):
        for k, v in val.items():
            # Skip auth/oauth/config noise keys that never hold public contact clues
            if str(k) in ("chats", "client_id", "turnstile_site_key", "aliyun_captcha_prefix"):
                continue
            _collect_text_fragments(v, out, depth + 1)
        return
    if isinstance(val, list):
        for it in val[:40]:
            _collect_text_fragments(it, out, depth + 1)


def _norm_tg_url(handle_or_path: str) -> str | None:
    p = handle_or_path.strip().strip("/").rstrip(".,;:!?\"'）】》>")
    if not p or p.lower() in _TG_SKIP_PATHS or (p.startswith("+") and len(p) < 6):
        return None
    if len(p) < 3:
        return None
    return f"https://t.me/{p}"


def _is_valid_wechat_val(s: str) -> bool:
    v = str(s or "").strip()
    if not v:
        return False
    if v.lower().startswith("http"):
        try:
            p = urllib.parse.urlsplit(v)
        except ValueError:
            return False
        host = (p.hostname or "").lower()
        if host in ("weixin.qq.com", "u.wechat.com", "work.weixin.qq.com"):
            path = (p.path or "").rstrip("/")
            low_path = path.lower()
            if low_path in {"", "/", "/r", "/r/mp", "/g", "/q", "/kfid", "/ct", "/u", "/ca"}:
                return False
            last_seg = path.rsplit("/", 1)[-1] if "/" in path else path
            if len(last_seg) < 6:
                return False
        return True
    return v.lower() not in _WECHAT_STOP


def _valid_email(addr: str) -> bool:
    low = addr.strip().lower()
    if "@" not in low or _EMAIL_BAD_SUFFIX.search(low):
        return False
    local, host = low.split("@", 1)
    if local in _EMAIL_BAD_LOCALS or host in _EMAIL_BAD_HOSTS:
        return False
    if local.startswith(("noreply", "no-reply")):
        return False
    if host == "qq.com" and local in ("12345", "123456", "1234567", "000000"):
        return False
    return True


def _valid_qq_num(num: str) -> bool:
    s = str(num or "").strip()
    if not re.fullmatch(r"[1-9][0-9]{4,10}", s):
        return False
    if _DATE_NUM_RE.match(s) or _MOBILE_NUM_RE.match(s) or s in _BAD_DUMMY_NUMS:
        return False
    if len(s) >= 7 and len(set(s)) <= 1:
        return False
    return True


def _uniq(seq: list[str], cap: int = 12) -> list[str]:
    out: list[str] = []
    seen: set[str] = set()
    for item in seq:
        s = str(item or "").strip()
        k = s.lower()
        if s and k not in seen:
            seen.add(k)
            out.append(s)
            if len(out) >= cap:
                break
    return out


def extract_contacts(
    texts_by_source: dict[str, str],
    status_obj: dict[str, Any] | None = None,
    domain: str = "",
) -> dict[str, Any]:
    """Extract normalized multi-channel contacts from raw public station texts & status objects."""
    qq_groups: list[str] = []
    qq_accounts: list[str] = []
    qq_link_sharers: list[str] = []
    qq_group_meta: dict[str, dict[str, Any]] = {}
    qr_images: list[str] = []
    telegram: list[str] = []
    wechat: list[str] = []
    discord: list[str] = []
    emails: list[str] = []
    docs_urls: list[str] = []
    support_urls: list[str] = []
    shop_urls: list[str] = []
    sources_used: list[str] = []
    contact_lines: list[str] = []

    st = status_obj if isinstance(status_obj, dict) else {}

    def _merge_meta(key: str, cls: dict[str, Any]) -> None:
        prev = qq_group_meta.get(key)
        if not prev:
            qq_group_meta[key] = dict(cls)
            return
        merged_m = dict(prev) if _meta_rank_tuple(prev) >= _meta_rank_tuple(cls) else dict(cls)
        if prev.get("join_url") and not merged_m.get("join_url"):
            merged_m["join_url"] = prev["join_url"]
        if cls.get("join_url"):
            merged_m["join_url"] = cls["join_url"]
        if prev.get("seq") is not None and merged_m.get("seq") is None:
            merged_m["seq"] = prev["seq"]
        if prev.get("context") and not merged_m.get("context"):
            merged_m["context"] = prev["context"]
        qq_group_meta[key] = merged_m

    # 1. Explicit structured status/settings fields (New API & Sub2API)
    for k in ("docs_link", "DocumentInfo", "doc_url", "landing_tutorial_url"):
        u = _clean_url(st.get(k))
        if u:
            docs_urls.append(u)
            sources_used.append(f"status.{k}")

    for k in ("top_up_link", "purchase_subscription_url", "balance_low_notify_recharge_url"):
        u = _clean_url(st.get(k))
        if _is_valid_shop_url(u):
            shop_urls.append(u)
            sources_used.append(f"status.{k}")

    wq = _clean_url(st.get("wechat_qrcode"))
    if wq:
        qr_images.append(wq)
        sources_used.append("status.wechat_qrcode")

    for k in ("WechatInfo", "wechat_info"):
        val = str(st.get(k) or "").strip()
        if val:
            u = _clean_url(val)
            if u:
                wechat.append(u)
            sources_used.append(f"status.{k}")

    # Sub2API custom_menu_items & contact_info
    cmi = st.get("custom_menu_items")
    if isinstance(cmi, list):
        for item in cmi[:20]:
            if not isinstance(item, dict):
                continue
            lbl = str(item.get("label") or "").strip()
            url = _clean_url(item.get("url"))
            if not url:
                continue
            if re.search(r"发卡|购买|购卡|充值|订阅|买卡|商城|store|shop|topup", lbl, re.I) and _is_valid_shop_url(url):
                shop_urls.append(url)
                sources_used.append("menu")
            elif re.search(r"文档|教程|指南|使用|doc|wiki|guide|help", lbl, re.I):
                docs_urls.append(url)
                sources_used.append("menu")
            elif re.search(r"客服|工单|售后|联系|群|社区|论坛|support|tg|qq|discord", lbl, re.I):
                support_urls.append(url)
                sources_used.append("menu")

    frags: list[tuple[str, str]] = []
    for k in (
        "contact_info", "footer_html", "announcement", "announcements",
        "home_content", "site_subtitle", "faq", "TopupPageNotice",
        "RegisterInfo", "SiteDescription", "QqInfo",
    ):
        if st.get(k):
            tmp: list[str] = []
            _collect_text_fragments(st.get(k), tmp)
            if tmp:
                frags.append((f"status.{k}", "\n".join(tmp)))

    for src_name, raw_txt in sorted(texts_by_source.items()):
        if raw_txt:
            frags.append((src_name, raw_txt))

    for src_name, raw_txt in frags:
        plain, raw_urls = _html_to_text_with_links(raw_txt)
        hit_any = False

        qrs = _extract_qr_urls(raw_txt, plain)
        if qrs:
            qr_images.extend(qrs)
            hit_any = True

        for u_raw in raw_urls:
            u = _clean_url(u_raw)
            if not u:
                continue
            if _QQ_GROUP_URL_RE.match(u):
                gcode, sharer_uin = _decode_qun_busi_data(u)
                if sharer_uin:
                    qq_link_sharers.append(sharer_uin)
                # Classify link context if the raw URL appears on a text line
                link_cls: dict[str, Any] = {"status": "unknown", "role": "general"}
                for ln in plain.splitlines():
                    idx = ln.find(u[:32])
                    if idx >= 0:
                        m_end = re.search(r"[\s<>\"'\)\]]|$", ln[idx:])
                        u_end = idx + (m_end.start() if m_end else len(u))
                        link_cls = _classify_qq_group(ln[max(0, idx - 48):idx], ln[u_end:u_end + 32], ln)
                        if link_cls.get("context"):
                            cleaned_ctx = _clean_context_snippet(str(link_cls["context"]))
                            if cleaned_ctx:
                                link_cls["context"] = cleaned_ctx
                            else:
                                link_cls.pop("context", None)
                        break
                if gcode:
                    qq_groups.append(gcode)
                    link_cls["join_url"] = u
                    _merge_meta(gcode, link_cls)
                else:
                    qq_groups.append(u)
                    _merge_meta(u, link_cls)
                hit_any = True
            elif _QQ_WPA_URL_RE.match(u):
                qq_accounts.append(u)
                hit_any = True
            elif _WECHAT_KF_RE.match(u) or _WECHAT_QR_URL_RE.match(u):
                if _is_valid_wechat_val(u):
                    wechat.append(u)
                    hit_any = True
            elif _DISCORD_URL_RE.match(u):
                discord.append(u)
                hit_any = True
            elif m_tg := _TG_URL_RE.match(u):
                tgu = _norm_tg_url(m_tg.group(1))
                if tgu:
                    telegram.append(tgu)
                    hit_any = True
            elif _DOCS_HOST_RE.search(u):
                docs_urls.append(u)
                hit_any = True
            elif _SUPPORT_URL_RE.search(u):
                support_urls.append(u)
                hit_any = True

        for u_raw in raw_urls:
            if str(u_raw).lower().startswith("mailto:"):
                em = str(u_raw)[7:].split("?", 1)[0].strip()
                if _valid_email(em):
                    emails.append(em.lower())
                    hit_any = True

        ex_groups, ex_accts, ex_meta = _extract_qq_mentions(plain)
        if ex_groups or ex_accts:
            hit_any = True
        qq_groups.extend(ex_groups)
        qq_accounts.extend(ex_accts)
        for gk, gm in ex_meta.items():
            _merge_meta(gk, gm)

        for m in _TG_HANDLE_CTX_RE.finditer(plain):
            tgu = _norm_tg_url(m.group(1))
            if tgu:
                telegram.append(tgu)
                hit_any = True

        for m in _WECHAT_ID_RE.finditer(plain):
            wid = m.group(1).strip()
            if _is_valid_wechat_val(wid):
                wechat.append(wid)
                hit_any = True

        for m in _EMAIL_RE.finditer(plain):
            em = m.group(1).lower()
            if _valid_email(em):
                emails.append(em)
                hit_any = True

        for m in _SHOP_ANCHOR_RE.finditer(plain):
            u = _clean_url(m.group(1))
            if _is_valid_shop_url(u):
                shop_urls.append(u)
                hit_any = True

        for ln in plain.splitlines():
            clean_ln = re.sub(r"[#*`]+", "", ln).strip()
            clean_ln = _scrub_secrets(re.sub(r"\s+", " ", clean_ln))
            if 6 <= len(clean_ln) <= 220 and _CONTACT_LINE_RE.search(clean_ln):
                contact_lines.append(clean_ln)

        if hit_any or src_name.startswith("status.") and "contact_info" in src_name:
            sources_used.append(src_name)

    # Deduplicate qq_accounts against qq_groups, and drop link-sharers that just mirror real qq_accounts
    gset_lower = {x.lower() for x in qq_groups}
    qq_accounts = [q for q in qq_accounts if q.lower() not in gset_lower]
    qq_link_sharers = [u for u in qq_link_sharers if u.lower() not in gset_lower]

    rec: dict[str, Any] = {}
    mapped = (
        ("qq_groups", qq_groups),
        ("qq_accounts", qq_accounts),
        ("qq_link_sharers", qq_link_sharers),
        ("telegram", telegram),
        ("wechat", wechat),
        ("discord", discord),
        ("emails", emails),
        ("docs_urls", docs_urls),
        ("support_urls", support_urls),
        ("shop_urls", shop_urls),
    )
    for k, vals in mapped:
        cap = 24 if k == "qq_groups" else 16
        u_vals = _uniq(vals, cap=cap)
        if u_vals:
            rec[k] = u_vals

    u_qrs = _uniq(qr_images, cap=6)
    if u_qrs:
        rec["qr_images"] = u_qrs

    if rec.get("qq_groups") and qq_group_meta:
        keep_meta = {g: qq_group_meta[g] for g in rec["qq_groups"] if g in qq_group_meta}
        if keep_meta:
            rec["qq_group_meta"] = keep_meta

    biz = _extract_business_profile(st, frags, rec.get("shop_urls") or [], domain=domain)
    if biz:
        rec["business"] = biz

    excerpt = _scrub_secrets(" | ".join(_uniq(contact_lines, cap=6)))[:360]
    if excerpt:
        rec["notice_excerpt"] = excerpt
    if rec:
        rec["sources"] = _uniq(sources_used, cap=10)
    return rec


def _reclean_qq_side(vals: list[Any], meta_out: dict[str, dict[str, Any]], sharers_out: list[str], is_group: bool) -> list[str]:
    cleaned: list[str] = []
    for raw in vals or []:
        s = str(raw or "").strip()
        if not s:
            continue
        if s.lower().startswith("http"):
            u = _clean_url(s)
            if not u:
                continue
            if is_group and _QQ_GROUP_URL_RE.match(u):
                gcode, uin = _decode_qun_busi_data(u)
                if uin:
                    sharers_out.append(uin)
                if gcode:
                    cleaned.append(gcode)
                    cur = meta_out.get(gcode) or {"status": "unknown", "role": "general"}
                    cur = dict(cur)
                    cur["join_url"] = u
                    meta_out[gcode] = cur
                    continue
            cleaned.append(u)
        elif _valid_qq_num(s):
            cleaned.append(s)
    return cleaned


def _merge_group_meta(
    old_meta: dict[str, Any] | None,
    new_meta: dict[str, Any] | None,
    kept_groups: list[str],
) -> dict[str, dict[str, Any]]:
    om = old_meta if isinstance(old_meta, dict) else {}
    nm = new_meta if isinstance(new_meta, dict) else {}
    out: dict[str, dict[str, Any]] = {}
    for g in kept_groups:
        a = om.get(g) if isinstance(om.get(g), dict) else {}
        b = nm.get(g) if isinstance(nm.get(g), dict) else {}
        if not a and not b:
            continue
        # Prefer freshly extracted classification (`b`) over older `a`, unless `b` lacks fields
        merged_m = dict(b) if b else dict(a)
        for src in (a, b):
            if src.get("join_url") and not merged_m.get("join_url"):
                merged_m["join_url"] = src["join_url"]
        if merged_m.get("status") == "unknown" and a.get("status") not in (None, "unknown"):
            merged_m["status"] = a["status"]
        if merged_m.get("role") == "general" and a.get("role") not in (None, "general"):
            merged_m["role"] = a["role"]
        if merged_m.get("seq") is None and a.get("seq") is not None:
            merged_m["seq"] = a["seq"]
        if not merged_m.get("context") and a.get("context"):
            merged_m["context"] = a["context"]
        if merged_m.get("context"):
            cleaned_ctx = _clean_context_snippet(str(merged_m["context"]))
            if cleaned_ctx:
                merged_m["context"] = cleaned_ctx
            else:
                merged_m.pop("context", None)
        out[g] = merged_m
    return out


def merge_station_contact(
    old_rec: dict[str, Any] | None,
    new_rec: dict[str, Any],
    now_iso: str,
) -> dict[str, Any] | None:
    """Merge newly harvested contacts with historical record, cleaning URLs and fixing QQ classification."""
    old = old_rec if isinstance(old_rec, dict) else {}
    new = new_rec if isinstance(new_rec, dict) else {}

    # Offline fallback parse from saved notice_excerpt when no fresh live harvest arrived
    reparse: dict[str, Any] = {}
    if not new and old.get("notice_excerpt"):
        re_plain = str(old["notice_excerpt"]).replace(" | ", "\n")
        rg, ra, rm = _extract_qq_mentions(re_plain)
        if rg or ra:
            reparse = {"qq_groups": _uniq(rg, cap=24), "qq_accounts": _uniq(ra, cap=16), "qq_group_meta": rm}

    old_meta = dict(old.get("qq_group_meta") or {}) if isinstance(old.get("qq_group_meta"), dict) else {}
    new_meta = dict((new or reparse).get("qq_group_meta") or {}) if isinstance((new or reparse).get("qq_group_meta"), dict) else {}
    extra_sharers: list[str] = []

    old_groups = _reclean_qq_side(old.get("qq_groups") or [], old_meta, extra_sharers, is_group=True)
    old_accts = _reclean_qq_side(old.get("qq_accounts") or [], {}, extra_sharers, is_group=False)
    new_groups = _reclean_qq_side(new.get("qq_groups") or [], new_meta, extra_sharers, is_group=True)
    new_accts = _reclean_qq_side(new.get("qq_accounts") or [], {}, extra_sharers, is_group=False)
    rep_groups = reparse.get("qq_groups") or []
    rep_accts = reparse.get("qq_accounts") or []

    # Reclassification guards: if the updated parser explicitly puts a number into qq_accounts
    # (e.g. 群主3131547355), drop it from legacy qq_groups, and vice-versa.
    new_grp_set = {x.lower() for x in (new_groups or rep_groups)}
    new_acct_set = {x.lower() for x in (new_accts or rep_accts)}
    old_groups_clean = [g for g in old_groups if g.lower() not in (new_acct_set - new_grp_set)]
    combined_groups = _uniq(new_groups + old_groups_clean + rep_groups, cap=24) if new_groups else _uniq(old_groups_clean + rep_groups, cap=24)
    comb_grp_set = {x.lower() for x in combined_groups}
    old_accts_clean = [a for a in old_accts if a.lower() not in comb_grp_set]
    combined_accts = _uniq(
        [a for a in (new_accts + old_accts_clean + rep_accts) if a.lower() not in comb_grp_set],
        cap=16,
    ) if new_accts else _uniq(
        [a for a in (old_accts_clean + rep_accts) if a.lower() not in comb_grp_set],
        cap=16,
    )

    merged: dict[str, Any] = {}
    has_data = False
    if combined_groups:
        merged["qq_groups"] = combined_groups
        has_data = True
        gm = _merge_group_meta(old_meta, new_meta, combined_groups)
        if gm:
            merged["qq_group_meta"] = gm
    if combined_accts:
        merged["qq_accounts"] = combined_accts
        has_data = True

    combined_sharers = _uniq(
        [u for u in (list(old.get("qq_link_sharers") or []) + list(new.get("qq_link_sharers") or []) + extra_sharers)
         if u.lower() not in comb_grp_set],
        cap=16,
    )
    if combined_sharers:
        merged["qq_link_sharers"] = combined_sharers
        has_data = True

    url_fields = {"telegram", "wechat", "discord", "docs_urls", "support_urls", "shop_urls"}
    for f in CONTACT_FIELDS:
        if f in ("qq_groups", "qq_accounts", "qq_link_sharers"):
            continue
        raw_list = list(old.get(f) or []) + list(new.get(f) or [])
        norm_list: list[str] = []
        for item in raw_list:
            s = str(item or "").strip()
            if not s:
                continue
            if f == "shop_urls":
                cu = _clean_url(s)
                if _is_valid_shop_url(cu):
                    norm_list.append(cu)
            elif f == "wechat":
                if s.lower().startswith("http"):
                    cu = _clean_url(s)
                    if cu and _is_valid_wechat_val(cu):
                        norm_list.append(cu)
                elif _is_valid_wechat_val(s):
                    norm_list.append(s)
            elif f == "telegram":
                cu = _clean_url(s) if s.lower().startswith("http") else s
                if cu:
                    m_tg = _TG_URL_RE.match(cu)
                    if m_tg:
                        tgu = _norm_tg_url(m_tg.group(1))
                        if tgu:
                            norm_list.append(tgu)
                    elif not cu.lower().startswith("http"):
                        norm_list.append(cu)
            elif f in url_fields and s.lower().startswith("http"):
                cu = _clean_url(s)
                if cu:
                    norm_list.append(cu)
            else:
                norm_list.append(s)
        combined = _uniq(norm_list, cap=16)
        if combined:
            merged[f] = combined
            has_data = True

    qr_list: list[str] = []
    for item in list(old.get("qr_images") or []) + list(new.get("qr_images") or []):
        cu = _clean_url(item)
        if cu:
            qr_list.append(cu)
    combined_qr = _uniq(qr_list, cap=8)
    if combined_qr:
        merged["qr_images"] = combined_qr
        has_data = True

    ob = old.get("business") if isinstance(old.get("business"), dict) else {}
    nb = new.get("business") if isinstance(new.get("business"), dict) else {}
    if not nb and old.get("notice_excerpt"):
        nb = _extract_business_profile({}, [("notice", str(old["notice_excerpt"]).replace(" | ", "\n"))], merged.get("shop_urls") or [])
    merged_biz: dict[str, Any] = {}
    for lk in ("pay_methods", "plans", "trial_offer", "mirror_domains"):
        comb = _uniq(list(ob.get(lk) or []) + list(nb.get(lk) or []), cap=12)
        if comb:
            merged_biz[lk] = comb
    for sk in ("refund_policy", "quota_expiry", "last_announcement_at", "icp_no", "logo_url", "status_page_url", "self_use_or_demo"):
        val = nb.get(sk) or ob.get(sk)
        if sk in ("logo_url", "status_page_url") and val:
            val = _clean_url(val)
        if val:
            merged_biz[sk] = val
    for bk in ("invoice_supported", "agency_wholesale"):
        if nb.get(bk) or ob.get(bk):
            merged_biz[bk] = True
    if "register_enabled" in nb:
        merged_biz["register_enabled"] = nb["register_enabled"]
    elif "register_enabled" in ob:
        merged_biz["register_enabled"] = ob["register_enabled"]
    cr = nb.get("claimed_topup_rate_cny") if nb.get("claimed_topup_rate_cny") is not None else ob.get("claimed_topup_rate_cny")
    if cr is not None:
        merged_biz["claimed_topup_rate_cny"] = cr
    if merged_biz:
        merged["business"] = merged_biz
        has_data = True

    excerpt = _scrub_secrets(str(new.get("notice_excerpt") or old.get("notice_excerpt") or ""))[:360]
    if excerpt:
        merged["notice_excerpt"] = excerpt
        has_data = True
    if not has_data:
        return None
    merged["first_seen"] = str(old.get("first_seen") or now_iso)
    merged["last_seen"] = now_iso if new else str(old.get("last_seen") or now_iso)
    srcs = _uniq(list(old.get("sources") or []) + list(new.get("sources") or []), cap=12)
    if srcs:
        merged["sources"] = srcs
    return merged


def _fetch_text_json(url: str, ua: str, timeout: float) -> tuple[int, Any]:
    code, body, _ = R._get(url, ua, timeout)
    if code != 200 or not body:
        return code or 0, None
    if len(body) > 128_000:
        body = body[:128_000]
    try:
        return 200, json.loads(body.decode("utf-8", "replace"))
    except ValueError:
        return 200, None


_SVG_DATA_URL_RE = re.compile(r"<svg\b[^>]*>.*?</svg>|data:[^\s\"'<>]+;base64,[A-Za-z0-9+/=]{12,}", re.I | re.S)


def _strip_html_assets(raw_html: str) -> str:
    s = _SCRIPT_STYLE_RE.sub(" ", raw_html or "")
    return _SVG_DATA_URL_RE.sub(" ", s)


def _harvest_one(domain: str, ua: str, timeout: float, is_sub2api: bool = False) -> tuple[str, dict[str, Any]]:
    """Read-only public contact fetch for one relay domain."""
    texts: dict[str, str] = {}
    status_obj: dict[str, Any] = {}
    snap_sys = ""

    # Seed from existing cached raw snapshot first (zero network)
    raw_p = R.RAW / f"{domain}.json.gz"
    if raw_p.exists():
        try:
            with gzip.open(raw_p, "rt", encoding="utf-8") as fh:
                snap = json.load(fh)
            if isinstance(snap, dict):
                snap_sys = str(snap.get("system") or "").lower()
                if isinstance(snap.get("status"), dict):
                    status_obj.update(snap["status"])
        except Exception:  # noqa: BLE001
            pass

    sys_hint = str(status_obj.get("system_name") or status_obj.get("version") or "").lower()
    is_sub2api = is_sub2api or snap_sys == "sub2api" or ("sub2api" in sys_hint)

    origin = f"https://{domain}"
    code_s = 0
    if is_sub2api:
        code, j = _fetch_text_json(f"{origin}/api/v1/settings/public", ua, timeout)
        if code == 200 and isinstance(j, dict) and isinstance(j.get("data"), dict):
            status_obj.update(j["data"])
    else:
        # New API / One API / Veloera / Rix public status + announcements + custom homepage
        code_s, js = _fetch_text_json(f"{origin}/api/status", ua, timeout)
        if code_s == 200 and isinstance(js, dict) and isinstance(js.get("data"), dict):
            status_obj.update(js["data"])
        elif code_s != 200:
            c2, j2 = _fetch_text_json(f"{origin}/api/v1/settings/public", ua, min(timeout, 4.0))
            d2 = j2.get("data") if (c2 == 200 and isinstance(j2, dict)) else None
            if isinstance(d2, dict) and any(
                k in d2 for k in ("registration_enabled", "contact_info", "api_base_url", "site_subtitle")
            ):
                status_obj.update(d2)
                is_sub2api = True

        if not is_sub2api and (code_s == 200 or raw_p.exists()):
            for ep_key, ep in (("notice", "/api/notice"), ("about", "/api/about"), ("home", "/api/home_page_content")):
                code_e, je = _fetch_text_json(f"{origin}{ep}", ua, min(timeout, 4.5))
                if code_e == 200 and isinstance(je, dict) and je.get("success") is not False:
                    d = je.get("data")
                    frags: list[str] = []
                    _collect_text_fragments(d, frags)
                    if frags:
                        texts[ep_key] = "\n".join(frags)

    rec = extract_contacts(texts, status_obj=status_obj, domain=domain)
    has_channel = any(rec.get(k) for k in CONTACT_FIELDS)
    if not has_channel:
        c_h, body_h, _ = R._get(f"{origin}/", ua, min(timeout, 4.0))
        if c_h == 200 and body_h:
            raw_html = body_h[:80_000].decode("utf-8", "replace")
            if "Just a moment..." not in raw_html and "__CF$cv$params" not in raw_html:
                clean_html = _strip_html_assets(raw_html)
                if clean_html.strip():
                    texts["html"] = clean_html
                    rec = extract_contacts(texts, status_obj=status_obj, domain=domain)
    return domain, rec


def _select_missing_business_targets(pool: set[str] | list[str], prev_stations: dict[str, Any]) -> list[str]:
    """Return sorted domains from pool missing a station entry or non-empty business dict."""
    out: list[str] = []
    for dom in pool:
        rec = prev_stations.get(dom)
        biz = rec.get("business") if isinstance(rec, dict) else None
        if not isinstance(biz, dict) or not biz:
            out.append(dom)
    return sorted(set(out))


def cmd_harvest(args: argparse.Namespace) -> None:
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"
    state = json.loads((DATA / "stations-state.json").read_text(encoding="utf-8")) if (DATA / "stations-state.json").exists() else {}

    existing_doc: dict[str, Any] = {}
    if CONTACTS_FILE.exists():
        try:
            existing_doc = json.loads(CONTACTS_FILE.read_text(encoding="utf-8"))
        except Exception:  # noqa: BLE001
            existing_doc = {}
    prev_stations = existing_doc.get("stations") if isinstance(existing_doc.get("stations"), dict) else {}

    sub2api_set: set[str] = set()
    target_set: set[str] = set()
    if isinstance(state, dict):
        for d, st in state.items():
            if not isinstance(st, dict):
                continue
            sysn = str(st.get("last_system") or "").lower()
            if sysn == "sub2api":
                sub2api_set.add(d)
                if getattr(args, "include_stage0", False):
                    target_set.add(d)
            elif getattr(args, "include_stage0", False) and (st.get("last_status_http") == 200 or st.get("last_pricing_http") == 401):
                target_set.add(d)

    if getattr(args, "reclean_only", False):
        targets = []
    else:
        if getattr(args, "reharvest_candidates", False):
            targets = sorted(
                dom for dom, v in prev_stations.items()
                if isinstance(v, dict) and any(
                    v.get(k) for k in ("qq_groups", "qq_accounts", "wechat", "telegram", "emails", "support_urls", "notice_excerpt")
                )
            )
        elif getattr(args, "missing_business", False):
            pool = target_set | {p.name[:-8] for p in R.RAW.glob("*.json.gz")}
            targets = _select_missing_business_targets(pool, prev_stations)
        else:
            target_set |= {p.name[:-8] for p in R.RAW.glob("*.json.gz")}
            targets = sorted(target_set)
        if args.only:
            want = {R.norm_domain(x) for x in args.only if R.norm_domain(x)}
            targets = [d for d in targets if d in want] or sorted(want)
    if args.limit > 0:
        targets = targets[: args.limit]

    now_iso = R.now_iso()
    t0 = time.time()
    harvested: dict[str, dict[str, Any]] = {}
    if targets:
        print(f"contacts harvest: probing {len(targets)} stations (workers={args.workers}, timeout={args.timeout}s, deadline={args.deadline}s)", flush=True)
        with R.nowait_pool(max(1, args.workers)) as ex:
            futs = {ex.submit(_harvest_one, d, ua, args.timeout, d in sub2api_set): d for d in targets}
            for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
                d = futs[fut]
                try:
                    _, rec = fut.result()
                    if rec:
                        harvested[d] = rec
                except Exception:  # noqa: BLE001
                    pass
                if i % 1000 == 0 or i == len(targets):
                    print(f"  [{i}/{len(targets)}] {time.time() - t0:.1f}s with_contacts={len(harvested)}", flush=True)

    merged_stations: dict[str, dict[str, Any]] = {}
    all_domains = sorted(set(prev_stations) | set(harvested))
    for d in all_domains:
        m = merge_station_contact(prev_stations.get(d), harvested.get(d) or {}, now_iso)
        if m:
            merged_stations[d] = m

    out_doc = {
        "updated_at": now_iso,
        "stations_scanned": len(targets),
        "stations_with_contacts": len(merged_stations),
        "stations": merged_stations,
    }
    CONTACTS_FILE.parent.mkdir(parents=True, exist_ok=True)
    CONTACTS_FILE.write_text(json.dumps(out_doc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    channel_counts = {f: sum(1 for r in merged_stations.values() if r.get(f)) for f in CONTACT_FIELDS}
    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "stations_scanned": len(targets),
        "stations_with_contacts": len(merged_stations),
        "newly_found_or_updated": len(harvested),
        "channel_counts": channel_counts,
    }, ensure_ascii=False, indent=2))


def _load_ledger_meta(ops_dir: Path) -> dict[str, dict[str, str]]:
    p = ops_dir / "station-ledger.csv"
    if not p.exists():
        return {}
    out: dict[str, dict[str, str]] = {}
    try:
        with p.open("r", encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                dom = str(row.get("domain") or "").strip().lower()
                if dom:
                    out[dom] = row
    except Exception:  # noqa: BLE001
        return {}
    return out


def _load_raw_meta(data_dir: Path, dom: str) -> tuple[str, int]:
    p = data_dir / "raw" / f"{dom}.json.gz"
    if not p.exists():
        return "", 0
    try:
        snap = json.loads(gzip.decompress(p.read_bytes()).decode("utf-8"))
        st = snap.get("status") if isinstance(snap.get("status"), dict) else {}
        px = snap.get("pricing") if isinstance(snap.get("pricing"), dict) else {}
        models = px.get("data") if isinstance(px.get("data"), list) else []
        return str(st.get("system_name") or "").strip(), len(models)
    except Exception:  # noqa: BLE001
        return "", 0


def _split_num_links(vals: list[Any]) -> tuple[list[str], list[str]]:
    nums: list[str] = []
    links: list[str] = []
    for v in vals or []:
        s = str(v or "").strip()
        if not s:
            continue
        if s.lower().startswith("http"):
            links.append(s)
        else:
            nums.append(s)
    return _uniq(nums, cap=64), _uniq(links, cap=64)


def _format_group_detail(groups: list[str], meta_map: dict[str, Any], rec_set: set[str]) -> str:
    parts: list[str] = []
    for g in groups:
        m = meta_map.get(g) if isinstance(meta_map.get(g), dict) else {}
        tags: list[str] = []
        if g in rec_set:
            tags.append("推荐")
        st = str(m.get("status") or "unknown")
        if st == "full":
            tags.append("已满")
        elif st == "nearly_full":
            tags.append("快满")
        elif st == "open":
            tags.append("可加")
        rl = str(m.get("role") or "general")
        rl_zh = {"notice": "禁言通知", "vip_paid": "VIP/付费", "support": "售后客服", "chat": "交流群"}.get(rl)
        if rl_zh:
            tags.append(rl_zh)
        if m.get("seq") is not None:
            tags.append(f"{m['seq']}群")
        parts.append(f"{g}[{'/'.join(tags)}]" if tags else g)
    return "; ".join(parts)


def _brand_stem(dom: str, name: str) -> str:
    d = str(dom or "").lower().strip()
    parts = [p for p in d.split(".") if p]
    if len(parts) >= 3 and re.fullmatch(r"(?:api\d*|newapi|relay\d*|hk|us|cf|cn|sub|app|open|gpt|emtf|\d+)", parts[0]):
        parts = parts[1:]
    stem = re.sub(r"[\W_]+", "", parts[0] if parts else d)
    n = re.sub(r"[\W_]+", "", str(name or "").lower())
    return n if (n and n != re.sub(r"[\W_]+", "", d) and len(n) <= 24) else stem


def export_qq_datasets(data_dir: Path | None = None, ops_dir: Path | None = None) -> dict[str, Any]:
    """Export clean, multi-group-classified station owner QQ & service QQ group datasets under data/ops/."""
    d_dir = data_dir or DATA
    o_dir = ops_dir or OPS_DIR
    sts = load_contacts(d_dir)
    ledger = _load_ledger_meta(o_dir)

    station_rows: list[dict[str, Any]] = []
    for dom, rec in sts.items():
        if not isinstance(rec, dict):
            continue
        grp_nums, grp_links = _split_num_links(rec.get("qq_groups") or [])
        acct_field_nums, acct_links = _split_num_links(rec.get("qq_accounts") or [])
        sharer_nums, _ = _split_num_links(rec.get("qq_link_sharers") or [])
        email_qqs: list[str] = []
        for em in (rec.get("emails") or []):
            m = _QQ_EMAIL_NUM_RE.match(str(em or "").strip())
            if m and _valid_qq_num(m.group(1)):
                email_qqs.append(m.group(1))
        email_qqs = _uniq(email_qqs, cap=32)
        acct_nums = _uniq([*acct_field_nums, *email_qqs], cap=64)
        sharer_only = [q for q in sharer_nums if q not in set(acct_nums)]
        if not (grp_nums or grp_links or acct_nums or acct_links or sharer_only):
            continue

        split = pick_recommended_qq_groups(rec)
        g_meta = rec.get("qq_group_meta") if isinstance(rec.get("qq_group_meta"), dict) else {}
        all_groups_ordered = split["all_ordered"]
        detail_str = _format_group_detail(all_groups_ordered, g_meta, set(split["recommended"]))

        meta = ledger.get(dom, {})
        raw_name, models_count = _load_raw_meta(d_dir, dom)
        station_name = str(meta.get("site_name") or "").strip() or raw_name or dom
        tier = str(meta.get("tier") or "").strip() or "unknown"
        acct_sources: dict[str, set[str]] = {}
        for q in acct_field_nums:
            acct_sources.setdefault(q, set()).add("qq_field")
        for q in email_qqs:
            acct_sources.setdefault(q, set()).add("qq_email")
        for q in sharer_only:
            acct_sources.setdefault(q, set()).add("qun_share_uin")
        for q in acct_links:
            acct_sources.setdefault(q, set()).add("qq_link")

        station_rows.append({
            "domain": dom,
            "station_name": station_name,
            "tier": tier,
            "models_count": models_count,
            "group_count": len(all_groups_ordered),
            "recommended_qq_groups": split["recommended"],
            "notice_qq_groups": split["notice"],
            "vip_or_paid_qq_groups": split["vip_paid"],
            "full_qq_groups": split["full"],
            "qq_groups_detail": detail_str,
            "qq_group_meta": g_meta,
            "all_groups_ordered": all_groups_ordered,
            "qq_group_numbers": grp_nums,
            "qq_group_links": grp_links,
            "qq_account_numbers": acct_nums,
            "qq_account_links": acct_links,
            "sharer_qq_from_links": sharer_only,
            "acct_sources": acct_sources,
            "wechat": _uniq(rec.get("wechat") or [], cap=16),
            "telegram": _uniq(rec.get("telegram") or [], cap=16),
            "emails": _uniq(rec.get("emails") or [], cap=16),
            "docs_urls": _uniq(rec.get("docs_urls") or [], cap=16),
            "shop_urls": _uniq(rec.get("shop_urls") or [], cap=16),
            "notice_excerpt": str(rec.get("notice_excerpt") or "").strip(),
            "first_seen": str(rec.get("first_seen") or ""),
            "last_seen": str(rec.get("last_seen") or ""),
        })

    station_rows.sort(key=lambda r: (_TIER_SORT_ORDER.get(r["tier"], 5), -r["models_count"], r["domain"]))

    o_dir.mkdir(parents=True, exist_ok=True)
    st_csv = o_dir / "station-qq-contacts.csv"
    st_cols = [
        "domain", "station_name", "tier", "models_count", "group_count",
        "recommended_qq_groups", "notice_qq_groups", "vip_or_paid_qq_groups", "full_qq_groups",
        "qq_groups_detail", "qq_group_numbers", "qq_group_links",
        "qq_account_numbers", "qq_account_links", "sharer_qq_from_links",
        "wechat", "telegram", "emails", "docs_urls", "shop_urls",
        "notice_excerpt", "first_seen", "last_seen",
    ]
    with st_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(st_cols)
        for r in station_rows:
            w.writerow([
                r["domain"], r["station_name"], r["tier"], r["models_count"], r["group_count"],
                "; ".join(r["recommended_qq_groups"]), "; ".join(r["notice_qq_groups"]),
                "; ".join(r["vip_or_paid_qq_groups"]), "; ".join(r["full_qq_groups"]),
                r["qq_groups_detail"], "; ".join(r["qq_group_numbers"]), "; ".join(r["qq_group_links"]),
                "; ".join(r["qq_account_numbers"]), "; ".join(r["qq_account_links"]),
                "; ".join(r["sharer_qq_from_links"]),
                "; ".join(r["wechat"]), "; ".join(r["telegram"]), "; ".join(r["emails"]),
                "; ".join(r["docs_urls"]), "; ".join(r["shop_urls"]),
                r["notice_excerpt"], r["first_seen"], r["last_seen"],
            ])

    multi_csv = o_dir / "qq-multi-group-stations.csv"
    multi_rows = [r for r in station_rows if r["group_count"] >= 2]
    with multi_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow([
            "domain", "station_name", "tier", "models_count", "group_count",
            "recommended_qq_groups", "notice_qq_groups", "vip_or_paid_qq_groups", "full_qq_groups",
            "qq_groups_detail", "qq_account_numbers", "notice_excerpt",
        ])
        for r in multi_rows:
            w.writerow([
                r["domain"], r["station_name"], r["tier"], r["models_count"], r["group_count"],
                "; ".join(r["recommended_qq_groups"]), "; ".join(r["notice_qq_groups"]),
                "; ".join(r["vip_or_paid_qq_groups"]), "; ".join(r["full_qq_groups"]),
                r["qq_groups_detail"], "; ".join(r["qq_account_numbers"]), r["notice_excerpt"],
            ])

    groups_agg: dict[str, dict[str, Any]] = {}
    accts_agg: dict[str, dict[str, Any]] = {}
    row_by_dom = {r["domain"]: r for r in station_rows}

    for r in station_rows:
        rec_set = set(r["recommended_qq_groups"])
        g_meta = r["qq_group_meta"]
        for g in r["all_groups_ordered"]:
            kind = "link" if g.lower().startswith("http") else "number"
            gm = g_meta.get(g) if isinstance(g_meta.get(g), dict) else {}
            ent = groups_agg.setdefault(g, {
                "kind": kind, "max_models": 0, "domains": [], "names": [],
                "best_meta": None,
                "recommended": False, "notice": "",
            })
            ent["max_models"] = max(ent["max_models"], r["models_count"])
            ent["domains"].append(r["domain"])
            ent["names"].append(r["station_name"])
            if g in rec_set:
                ent["recommended"] = True
            if ent["best_meta"] is None:
                ent["best_meta"] = dict(gm) if gm else {"status": "unknown", "role": "general"}
            else:
                if _meta_rank_tuple(gm) > _meta_rank_tuple(ent["best_meta"]):
                    ent["best_meta"] = dict(gm)
                elif not ent["best_meta"].get("context") and gm.get("context"):
                    ent["best_meta"]["context"] = gm["context"]
                if gm.get("seq") is not None and ent["best_meta"].get("seq") is None:
                    ent["best_meta"]["seq"] = gm["seq"]
            if not ent["notice"] and r["notice_excerpt"]:
                ent["notice"] = r["notice_excerpt"]

        all_accts = (
            [("number", a) for a in r["qq_account_numbers"]]
            + [("number", a) for a in r["sharer_qq_from_links"]]
            + [("link", a) for a in r["qq_account_links"]]
        )
        for kind, a in all_accts:
            ent = accts_agg.setdefault(a, {
                "kind": kind, "sources": set(), "max_models": 0, "domains": [],
                "names": [], "groups": [], "wechat": [], "notice": "",
            })
            ent["sources"].update(r["acct_sources"].get(a) or ())
            ent["max_models"] = max(ent["max_models"], r["models_count"])
            ent["domains"].append(r["domain"])
            ent["names"].append(r["station_name"])
            ent["groups"].extend(r["recommended_qq_groups"] or r["all_groups_ordered"])
            ent["wechat"].extend(r["wechat"])
            if not ent["notice"] and r["notice_excerpt"]:
                ent["notice"] = r["notice_excerpt"]

    def _multi_type(doms: list[str]) -> str:
        u_doms = _uniq(doms, cap=200)
        if len(u_doms) <= 1:
            return "single_site"
        stems = {_brand_stem(d, row_by_dom[d]["station_name"]) for d in u_doms}
        if len(stems) <= 1:
            return "mirror_farm"
        # Check overlap via shared personal QQ / WeChat / notice prefix
        acct_sets = [set(row_by_dom[d]["qq_account_numbers"] + row_by_dom[d]["wechat"]) for d in u_doms]
        non_empty = [s for s in acct_sets if s]
        if len(non_empty) >= 2 and set.intersection(*non_empty):
            return "mirror_farm"
        notice_list = [re.sub(r"\s+", "", row_by_dom[d]["notice_excerpt"])[:18] for d in u_doms if len(row_by_dom[d]["notice_excerpt"]) >= 12]
        if len(notice_list) >= 2 and len(set(notice_list)) == 1:
            return "mirror_farm"
        # Unrelated domains where at least one carries distinct own groups
        has_extra_groups = any(len(row_by_dom[d]["all_groups_ordered"]) >= 2 for d in u_doms)
        return "template_suspect" if has_extra_groups else "shared_multi_site"

    grp_items = sorted(
        groups_agg.items(),
        key=lambda kv: (
            0 if kv[1]["kind"] == "number" else 1,
            1 if kv[1]["best_meta"].get("status") == "full" else 0,
            0 if kv[1]["recommended"] else 1,
            -len(set(kv[1]["domains"])),
            -kv[1]["max_models"],
            kv[0],
        ),
    )
    grp_csv = o_dir / "qq-groups-list.csv"
    with grp_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow([
            "qq_group", "kind", "status", "role", "seq", "recommended",
            "multi_domain_type", "station_count", "max_models",
            "domains", "station_names", "context_evidence", "sample_notice",
        ])
        for g, ent in grp_items:
            doms = _uniq(ent["domains"], cap=200)
            names = _uniq(ent["names"], cap=200)
            bm = ent["best_meta"]
            w.writerow([
                g, ent["kind"], bm.get("status") or "unknown", bm.get("role") or "general",
                bm.get("seq") if bm.get("seq") is not None else "",
                "yes" if ent["recommended"] else "no",
                _multi_type(doms), len(doms), ent["max_models"],
                "; ".join(doms), "; ".join(names), bm.get("context") or "", ent["notice"],
            ])

    acct_items = sorted(
        accts_agg.items(),
        key=lambda kv: (
            0 if kv[1]["kind"] == "number" else 1,
            1 if kv[1]["sources"] == {"qun_share_uin"} else 0,
            -len(set(kv[1]["domains"])),
            -kv[1]["max_models"],
            kv[0],
        ),
    )
    acct_csv = o_dir / "qq-accounts-list.csv"
    with acct_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow([
            "qq_account", "source", "station_count", "max_models",
            "domains", "station_names", "qq_groups_same_station", "wechat", "sample_notice",
        ])
        for a, ent in acct_items:
            doms = _uniq(ent["domains"], cap=200)
            names = _uniq(ent["names"], cap=200)
            grps = _uniq(ent["groups"], cap=64)
            wcs = _uniq(ent["wechat"], cap=32)
            src = "+".join(sorted(ent["sources"]))
            w.writerow([a, src, len(doms), ent["max_models"], "; ".join(doms), "; ".join(names), "; ".join(grps), "; ".join(wcs), ent["notice"]])

    rec_grp_num_items = sorted(
        [(g, ent) for g, ent in groups_agg.items() if ent["kind"] == "number" and ent["recommended"] and ent["best_meta"].get("status") != "full"],
        key=lambda kv: (-kv[1]["max_models"], -len(set(kv[1]["domains"])), kv[0]),
    )
    rec_grp_txt = o_dir / "qq-group-numbers-recommended.txt"
    rec_grp_txt.write_text("".join(f"{g}\n" for g, _ in rec_grp_num_items), encoding="utf-8")

    non_full_grp_num_items = sorted(
        [(g, ent) for g, ent in groups_agg.items() if ent["kind"] == "number" and ent["best_meta"].get("status") != "full"],
        key=lambda kv: (0 if kv[1]["recommended"] else 1, -kv[1]["max_models"], -len(set(kv[1]["domains"])), kv[0]),
    )
    grp_txt = o_dir / "qq-group-numbers.txt"
    grp_txt.write_text("".join(f"{g}\n" for g, _ in non_full_grp_num_items), encoding="utf-8")

    acct_num_items = sorted(
        [(a, ent) for a, ent in accts_agg.items() if ent["kind"] == "number" and ent["sources"] != {"qun_share_uin"}],
        key=lambda kv: (-kv[1]["max_models"], -len(set(kv[1]["domains"])), kv[0]),
    )
    acct_txt = o_dir / "qq-account-numbers.txt"
    acct_txt.write_text("".join(f"{a}\n" for a, _ in acct_num_items), encoding="utf-8")

    return {
        "stations_with_qq": len(station_rows),
        "stations_multi_group": len(multi_rows),
        "recommended_qq_group_numbers": len(rec_grp_num_items),
        "non_full_qq_group_numbers": len(non_full_grp_num_items),
        "full_qq_groups": sum(1 for _, e in grp_items if e["best_meta"].get("status") == "full"),
        "notice_qq_groups": sum(1 for _, e in grp_items if e["best_meta"].get("role") == "notice"),
        "vip_paid_qq_groups": sum(1 for _, e in grp_items if e["best_meta"].get("role") == "vip_paid"),
        "unique_qq_group_numbers": sum(1 for _, e in grp_items if e["kind"] == "number"),
        "unique_qq_group_links": sum(1 for _, e in grp_items if e["kind"] == "link"),
        "unique_qq_account_numbers": len(acct_num_items),
        "unique_qq_account_email_only": sum(1 for _, e in acct_num_items if e["sources"] == {"qq_email"}),
        "sharer_uins_from_links": sum(1 for _, e in acct_items if e["sources"] == {"qun_share_uin"}),
        "unique_qq_account_links": sum(1 for _, e in acct_items if e["kind"] == "link"),
        "files": [str(st_csv), str(multi_csv), str(grp_csv), str(acct_csv), str(rec_grp_txt), str(grp_txt), str(acct_txt)],
    }


def _load_intel_map(d_dir: Path) -> dict[str, dict[str, Any]]:
    p = d_dir / "intel.json"
    if not p.exists():
        return {}
    try:
        doc = json.loads(p.read_text(encoding="utf-8"))
        if isinstance(doc, dict) and isinstance(doc.get("domains"), dict):
            return doc["domains"]
        return doc if isinstance(doc, dict) else {}
    except Exception:  # noqa: BLE001
        return {}


def _load_suspect_qq_groups(o_dir: Path) -> set[str]:
    p = o_dir / "qq-groups-list.csv"
    if not p.exists():
        return set()
    out: set[str] = set()
    try:
        with p.open("r", encoding="utf-8-sig", newline="") as fh:
            for row in csv.DictReader(fh):
                if row.get("multi_domain_type") == "template_suspect":
                    out.add(str(row.get("qq_group") or "").strip())
    except Exception:  # noqa: BLE001
        return set()
    return out


_GENERIC_LOGO_HOSTS = frozenset({
    "unpkg.com", "cdn.jsdelivr.net", "fastly.jsdelivr.net", "cdn.bootcdn.net",
    "newapi.pro", "docs.newapi.pro", "registry.npmmirror.com", "npmmirror.com",
    "cdnjs.cloudflare.com", "esm.sh", "staticfile.org", "github.com",
    "raw.githubusercontent.com", "avatars.githubusercontent.com", "lobehub.com",
})


def export_ops_datasets(data_dir: Path | None = None, ops_dir: Path | None = None) -> dict[str, Any]:
    """Export station business profiles and Union-Find owner mirror-farm clusters under data/ops/."""
    d_dir = data_dir or DATA
    o_dir = ops_dir or OPS_DIR
    sts = load_contacts(d_dir)
    ledger = _load_ledger_meta(o_dir)
    intel = _load_intel_map(d_dir)
    suspect_groups = _load_suspect_qq_groups(o_dir)

    all_doms = sorted(dom for dom, rec in sts.items() if isinstance(rec, dict))
    parent = {d: d for d in all_doms}
    dom_signals: dict[str, set[str]] = {d: set() for d in all_doms}

    def _find(x: str) -> str:
        while parent[x] != x:
            parent[x] = parent[parent[x]]
            x = parent[x]
        return x

    def _union(a: str, b: str, sig: str) -> None:
        dom_signals[a].add(sig)
        dom_signals[b].add(sig)
        ra, rb = _find(a), _find(b)
        if ra != rb:
            if ra < rb:
                parent[rb] = ra
            else:
                parent[ra] = rb

    signal_index: dict[tuple[str, str], list[str]] = {}

    def _add_sig(kind: str, val: str, dom: str) -> None:
        v = str(val or "").strip().lower()
        if v:
            signal_index.setdefault((kind, v), []).append(dom)

    for dom in all_doms:
        rec = sts[dom]
        for g in (rec.get("qq_groups") or []):
            gs = str(g).strip()
            if gs and gs not in suspect_groups:
                _add_sig("qq_group", gs, dom)
        for q in (rec.get("qq_accounts") or []):
            _add_sig("qq_acct", str(q), dom)
        for em in (rec.get("emails") or []):
            m = _QQ_EMAIL_NUM_RE.match(str(em or "").strip())
            if m and _valid_qq_num(m.group(1)):
                _add_sig("qq_acct", m.group(1), dom)
        for w in (rec.get("wechat") or []):
            _add_sig("wechat", str(w), dom)
        for su in (rec.get("shop_urls") or []):
            try:
                sp = urllib.parse.urlsplit(str(su))
                path = sp.path.rstrip("/").lower()
                if len(path) >= 5 and path not in ("/pay", "/buy", "/topup", "/shop", "/store", "/recharge"):
                    _add_sig("shop", f"{sp.netloc.lower()}{path}", dom)
            except ValueError:
                pass
        biz = rec.get("business") if isinstance(rec.get("business"), dict) else {}
        lu = str(biz.get("logo_url") or "").strip()
        if lu:
            try:
                lp = urllib.parse.urlsplit(lu)
                lh = (lp.hostname or "").lower()
                lp_path = (lp.path or "").lower()
                if (
                    lh
                    and lh not in _GENERIC_LOGO_HOSTS
                    and not any(lh.endswith("." + gh) for gh in _GENERIC_LOGO_HOSTS)
                    and lp.path.strip("/") != ""
                    and "@lobehub/" not in lp_path
                    and lp_path not in _GENERIC_LOGO_TAILS
                ):
                    _add_sig("logo", lu, dom)
            except ValueError:
                pass
        for md in (biz.get("mirror_domains") or []):
            mdl = str(md).strip().lower()
            if mdl in sts and mdl != dom:
                _union(dom, mdl, "api_info_mirror")

    for (kind, _val), dom_list in signal_index.items():
        u_doms = _uniq(dom_list, cap=50)
        cap = 25 if kind == "logo" else 30
        if 2 <= len(u_doms) <= cap:
            base_d = u_doms[0]
            for other_d in u_doms[1:]:
                _union(base_d, other_d, kind)

    root_to_members: dict[str, list[str]] = {}
    for d in all_doms:
        root_to_members.setdefault(_find(d), []).append(d)

    multi_clusters: list[tuple[str, list[str]]] = []
    cluster_id_by_dom: dict[str, str] = {}
    for root, mems in root_to_members.items():
        if len(mems) >= 2:
            multi_clusters.append((root, sorted(mems)))
    multi_clusters.sort(key=lambda kv: (-len(kv[1]), kv[0]))
    for idx, (_root, mems) in enumerate(multi_clusters, 1):
        cid = f"C{idx:04d}"
        for d in mems:
            cluster_id_by_dom[d] = cid

    o_dir.mkdir(parents=True, exist_ok=True)
    biz_csv = o_dir / "station-business-profile.csv"
    biz_cols = [
        "domain", "station_name", "tier", "models_count", "domain_age_days", "last_announcement_at",
        "pay_methods", "refund_policy", "quota_expiry", "invoice_supported", "plans", "trial_offer",
        "agency_wholesale", "register_enabled", "self_use_or_demo", "claimed_topup_rate_cny",
        "icp_no", "status_page_url", "recommended_qq_groups", "qq_account_numbers", "wechat",
        "telegram", "shop_urls", "docs_urls", "qr_images_count", "cluster_id",
    ]
    station_cache: dict[str, dict[str, Any]] = {}
    profile_rows: list[tuple[tuple[int, int, str], list[Any]]] = []

    for dom in all_doms:
        rec = sts[dom]
        biz = rec.get("business") if isinstance(rec.get("business"), dict) else {}
        meta = ledger.get(dom, {})
        raw_name, models_count = _load_raw_meta(d_dir, dom)
        station_name = str(meta.get("site_name") or "").strip() or raw_name or dom
        tier = str(meta.get("tier") or "").strip() or "unknown"
        it = intel.get(dom) if isinstance(intel.get(dom), dict) else {}
        age_days = it.get("domain_age_days") if it.get("domain_age_days") is not None else meta.get("domain_age_days")
        split = pick_recommended_qq_groups(rec)
        acct_field_nums, _ = _split_num_links(rec.get("qq_accounts") or [])
        email_qqs = [
            m.group(1) for em in (rec.get("emails") or [])
            if (m := _QQ_EMAIL_NUM_RE.match(str(em or "").strip())) and _valid_qq_num(m.group(1))
        ]
        acct_nums = _uniq([*acct_field_nums, *email_qqs], cap=32)

        station_cache[dom] = {
            "station_name": station_name,
            "models_count": models_count,
            "recommended_qq_groups": split["recommended"],
            "qq_accounts": acct_nums,
            "wechat": rec.get("wechat") or [],
            "telegram": rec.get("telegram") or [],
            "shop_urls": rec.get("shop_urls") or [],
            "agency_wholesale": bool(biz.get("agency_wholesale")),
            "invoice_supported": bool(biz.get("invoice_supported")),
        }

        reg_en = biz.get("register_enabled")
        reg_str = "yes" if reg_en is True else ("no" if reg_en is False else "")
        row = [
            dom, station_name, tier, models_count, "" if age_days is None else age_days,
            biz.get("last_announcement_at") or "",
            "; ".join(biz.get("pay_methods") or []),
            biz.get("refund_policy") or "",
            biz.get("quota_expiry") or "",
            "yes" if biz.get("invoice_supported") else "",
            "; ".join(biz.get("plans") or []),
            "; ".join(biz.get("trial_offer") or []),
            "yes" if biz.get("agency_wholesale") else "",
            reg_str,
            biz.get("self_use_or_demo") or "",
            biz.get("claimed_topup_rate_cny") if biz.get("claimed_topup_rate_cny") is not None else "",
            biz.get("icp_no") or "",
            biz.get("status_page_url") or "",
            "; ".join(split["recommended"]),
            "; ".join(acct_nums),
            "; ".join(rec.get("wechat") or []),
            "; ".join(rec.get("telegram") or []),
            "; ".join(rec.get("shop_urls") or []),
            "; ".join(rec.get("docs_urls") or []),
            len(rec.get("qr_images") or []),
            cluster_id_by_dom.get(dom) or "",
        ]
        profile_rows.append(((_TIER_SORT_ORDER.get(tier, 5), -models_count, dom), row))

    profile_rows.sort(key=lambda x: x[0])
    with biz_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(biz_cols)
        for _, r in profile_rows:
            w.writerow(r)

    clusters_csv = o_dir / "owner-clusters.csv"
    cl_rows: list[tuple[tuple[int, int, str], list[Any]]] = []
    for root, mems in multi_clusters:
        cid = cluster_id_by_dom[mems[0]]
        max_m = max(station_cache[d]["models_count"] for d in mems)
        sigs = sorted({s for d in mems for s in dom_signals[d]})
        cl_rows.append(((-len(mems), -max_m, cid), [
            cid, len(mems), max_m,
            "; ".join(mems),
            "; ".join(_uniq([station_cache[d]["station_name"] for d in mems], cap=40)),
            "; ".join(sigs),
            "; ".join(_uniq([g for d in mems for g in station_cache[d]["recommended_qq_groups"]], cap=16)),
            "; ".join(_uniq([q for d in mems for q in station_cache[d]["qq_accounts"]], cap=16)),
            "; ".join(_uniq([wc for d in mems for wc in station_cache[d]["wechat"]], cap=16)),
            "; ".join(_uniq([tg for d in mems for tg in station_cache[d]["telegram"]], cap=16)),
            "; ".join(_uniq([su for d in mems for su in station_cache[d]["shop_urls"]], cap=12)),
            "yes" if any(station_cache[d]["agency_wholesale"] for d in mems) else "",
            "yes" if any(station_cache[d]["invoice_supported"] for d in mems) else "",
        ]))
    cl_rows.sort(key=lambda x: x[0])
    with clusters_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow([
            "cluster_id", "station_count", "max_models", "domains", "station_names", "shared_signals",
            "recommended_qq_groups", "qq_accounts", "wechat", "telegram", "shop_urls",
            "agency_wholesale", "invoice_supported",
        ])
        for _, r in cl_rows:
            w.writerow(r)

    return {
        "stations_exported": len(all_doms),
        "owner_clusters": len(cl_rows),
        "stations_in_clusters": sum(len(m) for _, m in multi_clusters),
        "with_pay_methods": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("pay_methods")),
        "with_refund_policy": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("refund_policy")),
        "with_quota_expiry": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("quota_expiry")),
        "with_invoice": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("invoice_supported")),
        "with_plans": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("plans")),
        "with_trial_offer": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("trial_offer")),
        "with_agency_wholesale": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("agency_wholesale")),
        "with_last_announcement_at": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("last_announcement_at")),
        "with_icp_no": sum(1 for d in all_doms if (sts[d].get("business") or {}).get("icp_no")),
        "with_qr_images": sum(1 for d in all_doms if sts[d].get("qr_images")),
        "files": [str(biz_csv), str(clusters_csv)],
    }


def _decode_one_qr_url(url: str, ua: str, timeout: float, img_mod: Any, zxing_mod: Any) -> list[str]:
    import io
    import urllib.request
    req = urllib.request.Request(url, headers={"User-Agent": ua})
    opener = R._get_opener()
    with opener.open(req, timeout=timeout) as resp:
        ctype = str(resp.headers.get("Content-Type") or "").lower()
        body = resp.read(2_000_001)
    if not body or len(body) > 2_000_000:
        return []
    if ctype and "html" in ctype:
        return []
    img = img_mod.open(io.BytesIO(body))
    if img.mode not in ("RGB", "L"):
        img = img.convert("RGB")
    res = zxing_mod.read_barcodes(img)
    return _uniq([r.text.strip() for r in res if getattr(r, "text", None) and r.text.strip()], cap=6)


def cmd_decode_qr(args: argparse.Namespace) -> None:
    try:
        from PIL import Image as PILImage  # type: ignore[import-not-found]
        import zxingcpp  # type: ignore[import-not-found]
    except ImportError as exc:
        raise SystemExit(
            f"decode-qr requires Pillow and zxing-cpp in the active Python environment ({exc}); "
            "run via isolated veridrop-eval\\.venv so relay-compare remains zero-dependency."
        )

    doc = json.loads(CONTACTS_FILE.read_text(encoding="utf-8")) if CONTACTS_FILE.exists() else {}
    sts = doc.get("stations") if isinstance(doc.get("stations"), dict) else {}
    cfg = R.load_config()
    ua = cfg.get("user_agent") or "Mozilla/5.0 (compatible; RelayPriceBot/0.1)"

    jobs = [(dom, u) for dom, rec in sorted(sts.items()) if isinstance(rec, dict) for u in (rec.get("qr_images") or [])]
    if args.limit > 0:
        jobs = jobs[: args.limit]
    t0 = time.time()
    print(f"decode-qr: scanning {len(jobs)} QR images (workers={args.workers}, deadline={args.deadline}s)", flush=True)

    decoded_rows: list[dict[str, Any]] = []
    by_dom_payloads: dict[str, list[str]] = {}
    with R.nowait_pool(max(1, args.workers)) as ex:
        futs = {ex.submit(_decode_one_qr_url, u, ua, args.timeout, PILImage, zxingcpp): (dom, u) for dom, u in jobs}
        for i, fut in enumerate(R.safe_completed(futs, args.deadline), 1):
            dom, u = futs[fut]
            try:
                texts = fut.result()
            except Exception:  # noqa: BLE001
                texts = []
            if texts:
                payload = " | ".join(texts)
                by_dom_payloads.setdefault(dom, []).extend(texts)
                ex_rec = extract_contacts({"qr": "\n".join(texts)})
                wc_qr = _WECHAT_QR_URL_RE.findall("\n".join(texts))
                decoded_rows.append({
                    "domain": dom,
                    "image_url": u,
                    "decoded_payload": payload[:300],
                    "qq_groups": ex_rec.get("qq_groups") or [],
                    "qq_accounts": ex_rec.get("qq_accounts") or [],
                    "wechat": _uniq(list(ex_rec.get("wechat") or []) + wc_qr, cap=8),
                    "telegram": ex_rec.get("telegram") or [],
                })
            if i % 50 == 0 or i == len(jobs):
                print(f"  [{i}/{len(jobs)}] {time.time() - t0:.1f}s decoded={len(decoded_rows)}", flush=True)

    now_iso = R.now_iso()
    updated_stations = 0
    for dom, texts in by_dom_payloads.items():
        joined = "\n".join(texts)
        qr_rec = extract_contacts({"qr": joined})
        wc_qr = _WECHAT_QR_URL_RE.findall(joined)
        if wc_qr:
            qr_rec["wechat"] = _uniq(list(qr_rec.get("wechat") or []) + wc_qr, cap=12)
        if any(qr_rec.get(k) for k in ("qq_groups", "qq_accounts", "wechat", "telegram")):
            merged = merge_station_contact(sts.get(dom), qr_rec, now_iso)
            if merged:
                sts[dom] = merged
                updated_stations += 1

    if by_dom_payloads:
        out_doc = {
            "updated_at": now_iso,
            "stations_scanned": doc.get("stations_scanned") or len(sts),
            "stations_with_contacts": len(sts),
            "stations": sts,
        }
        CONTACTS_FILE.write_text(json.dumps(out_doc, ensure_ascii=False, indent=1, sort_keys=True), encoding="utf-8")

    OPS_DIR.mkdir(parents=True, exist_ok=True)
    qr_csv = OPS_DIR / "qr-decoded-report.csv"
    with qr_csv.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(["domain", "image_url", "decoded_payload", "extracted_qq_groups", "extracted_qq_accounts", "extracted_wechat", "extracted_telegram"])
        for r in decoded_rows:
            w.writerow([
                r["domain"], r["image_url"], r["decoded_payload"],
                "; ".join(r["qq_groups"]), "; ".join(r["qq_accounts"]),
                "; ".join(r["wechat"]), "; ".join(r["telegram"]),
            ])

    print(json.dumps({
        "elapsed_s": round(time.time() - t0, 1),
        "images_scanned": len(jobs),
        "images_decoded": len(decoded_rows),
        "stations_enriched": updated_stations,
        "report_csv": str(qr_csv),
    }, ensure_ascii=False, indent=2))


def cmd_export_csv(_args: argparse.Namespace) -> None:
    sts = load_contacts(DATA)
    OPS_DIR.mkdir(parents=True, exist_ok=True)
    cols = ["domain", "first_seen", "last_seen", *CONTACT_FIELDS, "notice_excerpt"]
    with CONTACTS_CSV.open("w", encoding="utf-8-sig", newline="") as fh:
        w = csv.writer(fh)
        w.writerow(cols)
        for d in sorted(sts):
            r = sts[d]
            w.writerow([
                d,
                r.get("first_seen") or "",
                r.get("last_seen") or "",
                *("; ".join(r.get(f) or []) for f in CONTACT_FIELDS),
                r.get("notice_excerpt") or "",
            ])
    print(f"exported {len(sts)} station contacts -> {CONTACTS_CSV}")


def cmd_export_qq(_args: argparse.Namespace) -> None:
    print(json.dumps(export_qq_datasets(DATA, OPS_DIR), ensure_ascii=False, indent=2))


def cmd_export_ops(_args: argparse.Namespace) -> None:
    print(json.dumps(export_ops_datasets(DATA, OPS_DIR), ensure_ascii=False, indent=2))


def main() -> None:
    ap = argparse.ArgumentParser(description=__doc__, formatter_class=argparse.RawDescriptionHelpFormatter)
    sub = ap.add_subparsers(dest="cmd", required=True)
    hv = sub.add_parser("harvest")
    hv.add_argument("--workers", type=int, default=96)
    hv.add_argument("--timeout", type=float, default=5.0)
    hv.add_argument("--deadline", type=float, default=240.0)
    hv.add_argument("--limit", type=int, default=0)
    hv.add_argument("--only", nargs="*")
    hv.add_argument("--include-stage0", action="store_true")
    hv.add_argument("--reharvest-candidates", action="store_true")
    hv.add_argument("--missing-business", action="store_true")
    hv.add_argument("--reclean-only", action="store_true")
    hv.set_defaults(func=cmd_harvest)

    dq = sub.add_parser("decode-qr")
    dq.add_argument("--workers", type=int, default=24)
    dq.add_argument("--timeout", type=float, default=5.0)
    dq.add_argument("--deadline", type=float, default=120.0)
    dq.add_argument("--limit", type=int, default=0)
    dq.set_defaults(func=cmd_decode_qr)

    ex = sub.add_parser("export-csv")
    ex.set_defaults(func=cmd_export_csv)

    eq = sub.add_parser("export-qq")
    eq.set_defaults(func=cmd_export_qq)

    eo = sub.add_parser("export-ops")
    eo.set_defaults(func=cmd_export_ops)

    args = ap.parse_args()
    args.func(args)
    sys.stdout.flush()
    os._exit(0)


if __name__ == "__main__":
    main()
