"""Build `/merchant/` page: strict merchant cooperation charter, ownership claim wizard, notice publisher & public registry."""
from __future__ import annotations

import json
from html import escape as E
from typing import Any
from urllib.parse import quote

import community as CMTY
import merchants as M


def build_merchant_page(
    site: Any,
    cfg: dict[str, Any],
    *,
    merchants_map: dict[str, dict[str, Any]] | None = None,
    notices_list: list[dict[str, Any]] | None = None,
    verif_map: dict[str, dict[str, Any]] | None = None,
) -> None:
    """Render `/merchant/` portal with strict neutrality red-lines, claim & notice forms, and public audit table."""
    merchants_map = merchants_map or {}
    notices_list = notices_list or []
    verif_map = verif_map or {}
    gh_issues = str(cfg.get("github_issues_url") or "").strip()

    verified_list = [(dom, m) for dom, m in merchants_map.items() if isinstance(m, dict) and m.get("status") == "verified"]
    suspended_list = [(dom, m) for dom, m in merchants_map.items() if isinstance(m, dict) and m.get("status") in ("suspended", "revoked")]
    approved_notices = [n for n in notices_list if isinstance(n, dict) and n.get("status") == "approved"]

    verified_rows = []
    for dom_key, m in sorted(verified_list, key=lambda x: str(x[1].get("domain") or x[0] or "")):
        dom = str(m.get("domain") or dom_key or "")
        brand = str(m.get("brand_name") or m.get("name") or dom)
        proof = m.get("ownership_proof") if isinstance(m.get("ownership_proof"), dict) else {}
        sla = m.get("sla") if isinstance(m.get("sla"), dict) else {}
        tier_lbl = {"claimed": "已认领站长", "probe_partner": "供 Key 定时实测伙伴", "verified_sponsor": "透明赞助伙伴"}.get(
            str(m.get("tier") or "claimed"), "已认领站长"
        )
        method_lbl = {"well_known_txt": ".well-known 文件", "dns_txt": "DNS TXT", "status_notice": "系统公告挑战"}.get(
            str(proof.get("method") or ""), "域名核验"
        )
        vr = verif_map.get(dom) or {}
        verdict = str(vr.get("verdict") or "待探针实测")
        sla_tags = []
        if sla.get("no_tamper_pledge"):
            sla_tags.append("反掉包承诺")
        if sla.get("open_readonly_pricing"):
            sla_tags.append("只读报价")
        if sla.get("probe_key_submitted"):
            sla_tags.append("供 Key 实测")
        verified_rows.append(
            f'<tr><td><a href="/site/{quote(dom, safe=".-_")}/"><b>{E(brand)}</b></a>'
            + (f'<small class="muted" style="display:block">{E(dom)}</small>' if brand != dom else "")
            + f'</td><td><span class="badge ok">{E(tier_lbl)}</span></td>'
            f'<td><code>{E(method_lbl)}</code> · {E(str(proof.get("verified_at") or "")[:10] or "—")}</td>'
            f'<td>{E(" / ".join(sla_tags) or "基础契约")}</td>'
            f'<td>{E(verdict)}</td></tr>'
        )

    verified_tbody = "".join(verified_rows) if verified_rows else (
        '<tr><td colspan="5" class="muted">商家自助认领系统刚刚上线，暂无历史认领站长；完成下方「域名所有权核验 + 合规承诺」后即可公示入驻。</td></tr>'
    )

    suspended_html = ""
    if suspended_list:
        sus_items = "".join(
            f'<li><b>{E(str(m.get("domain") or dom_key or ""))}</b>（状态：<code>{E(str(m.get("status") or ""))}</code>）— {E(str(m.get("suspend_reason") or "触发风控"))}</li>'
            for dom_key, m in sorted(suspended_list, key=lambda x: str(x[1].get("domain") or x[0] or ""))
        )
        suspended_html = f'<div class="callout warn"><p><b>风控熔断 / 停权公示（{len(suspended_list)} 家）：</b> 以下站点因实测掉包/造假或违规行为被冻结认领及发公告资格：</p><ul>{sus_items}</ul></div>'

    qq_hint = f" · 也可先加{CMTY.inline(cfg)}沟通对接" if CMTY.qq_group(cfg) else ""
    gh_note = f'或在核验通过后直接前往 <a href="{E(gh_issues)}" target="_blank" rel="noopener">GitHub Issue</a> 归档' if gh_issues else "并保留返回的命令行 / JSON 归档凭证提交审核"

    body = f"""
<section class="hero sm st-hero-compact">
  <h1>商家入驻认领与活动管理中心</h1>
  <p class="lead">机检域名所有权即可认领档案并发布透明活动（已认领 <b>{len(verified_list)}</b> 家 · 生效活动 <b>{len(approved_notices)}</b> 条 · 风控冻结 <b>{len(suspended_list)}</b> 家{qq_hint}）；认领绝不干涉评分排序。</p>
</section>

<details class="mc-mobile-rules">
  <summary><b>查看 4 条入驻与合作硬红线</b>（所有权机检 · 不改分 · 同域链接 · 假模型自动熔断）</summary>
  <ul>
    <li><b>必须通过域名所有权机检</b>：仅支持 <code>.well-known/agentied-verify.txt</code>、<code>_agentied-verify</code> DNS TXT 或公开公告栏挑战码。</li>
    <li><b>认领与合作绝不干涉打分</b>：七维评分公式、Stage 1 B 级封顶线与自然榜单排序完全独立，绝不卖分、绝不删差评。</li>
    <li><b>活动发布 4 重合规约束</b>：每站最多 <b>2</b> 条生效、≤ <b>30 天</b>、外链锁定本站同域、禁密钥与夸大营销词。</li>
    <li><b>触发风控自动熔断冻结</b>：检出 <code>fake</code> 或 <code>suspect</code> 立即停权、吊销全部活动并全站公示红牌。</li>
  </ul>
</details>

<div class="mc-layout" id="merchant-app" data-gh="{E(gh_issues)}">
  <section class="verify-box mc-main" data-tabs>
    <div class="tab-list mc-tabs" role="tablist" aria-label="商家管理步骤">
      <button type="button" id="mc-tab-claim" role="tab" class="on" aria-selected="true" aria-controls="mc-panel-claim">① 域名所有权认领</button>
      <button type="button" id="mc-tab-notice" role="tab" aria-selected="false" tabindex="-1" aria-controls="mc-panel-notice">② 发布活动 / 维护通知</button>
      <button type="button" id="mc-tab-registry" role="tab" aria-selected="false" tabindex="-1" aria-controls="mc-panel-registry">③ 已核验与熔断公示（{len(verified_list) + len(suspended_list)}）</button>
    </div>

    <div id="mc-panel-claim" role="tabpanel" aria-labelledby="mc-tab-claim">
      <p class="muted mc-hint">先生成专属挑战码放到对应位置，再点「实时机检所有权」；无边缘 KV 时也会实时 HTTPS/DNS 校验{gh_note}。</p>
      <form id="mc-claim-form" class="subform" novalidate>
        <div class="row2">
          <label>站点域名 <em>*</em><input name="domain" required placeholder="例如 your-relay.com" autocomplete="off" spellcheck="false"></label>
          <label>站点品牌名称<input name="brand_name" placeholder="展示名称（不含泛称，如 闪电API）" autocomplete="off"></label>
        </div>
        <div class="row2">
          <label>所有权验证方式
            <select name="method">
              <option value="well_known_txt">方式 1：根目录 /.well-known/agentied-verify.txt（推荐）</option>
              <option value="dns_txt">方式 2：域名 DNS TXT 记录 _agentied-verify</option>
              <option value="status_notice">方式 3：公开 /api/status 或 settings/public 公告栏</option>
            </select>
          </label>
          <label>挑战码（可点击下方按钮自动生成）<input name="code" placeholder="点击「生成挑战码」获取" autocomplete="off" spellcheck="false"></label>
        </div>
        <div class="row2">
          <label>公开售后 QQ 群（可选）<input name="qq_group" placeholder="仅填公开群号，勿填私人手机/密钥" autocomplete="off"></label>
          <label>公开 Telegram / 频道（可选）<input name="telegram" placeholder="例如 https://t.me/your_channel" autocomplete="off"></label>
        </div>
        <div class="row2">
          <label>自报日均用量（可选，展示标「商家自报」）
            <select name="daily_usage_tier">
              <option value="">不公开</option>
              <option value="lt_1m">日均 &lt; 100 万 Token</option>
              <option value="1m_50m">日均 100 万 – 5,000 万 Token</option>
              <option value="50m_500m">日均 5,000 万 – 5 亿 Token</option>
              <option value="gt_500m">日均 5 亿+ Token（高并发大站）</option>
            </select>
          </label>
          <label>同域公开监控 / 状态页（可选 HTTPS）<input name="public_status_url" placeholder="https://status.your-relay.com/" autocomplete="off" spellcheck="false"></label>
        </div>
        <div class="row2">
          <label><input type="checkbox" name="open_pricing"> 已/将开放只读公开价格接口（申请 Stage 1 比价）</label>
          <label><input type="checkbox" name="probe_key"> 免费供测试 Key 接入 L4 定时探针（解锁 A/S 级）</label>
        </div>
        <label><input type="checkbox" name="no_tamper_pledge" required> <b>合规契约 *</b>：承诺不篡改模型响应、不隐藏降智/混池，若触发真伪/掉包红牌无条件接受自动熔断与证据公示。</label>
        <div class="actions">
          <button type="button" class="btn" id="mc-init-btn">1. 生成挑战码</button>
          <button type="submit" class="btn primary" id="mc-verify-btn">2. 实时机检所有权</button>
          <button type="button" class="btn" id="mc-copy-claim" disabled>复制认领凭证 / CLI</button>
          <span class="status" id="mc-claim-status" aria-live="polite"></span>
        </div>
        <pre id="mc-claim-out" class="out" hidden></pre>
      </form>
    </div>

    <div id="mc-panel-notice" role="tabpanel" aria-labelledby="mc-tab-notice" hidden>
      <p class="muted mc-hint">发布前需已完成域名认领；提交后自动执行同域链接、有效期（≤30 天）、配额（≤2 条）与违禁词机检，审核后同步首页活动窗。</p>
      <form id="mc-notice-form" class="subform" novalidate>
        <div class="row2">
          <label>已认领域名 <em>*</em><input name="domain" required placeholder="例如 your-relay.com" autocomplete="off" spellcheck="false"></label>
          <label>通知类型
            <select name="kind">
              <option value="promo">限时优惠 / 充值赠送（promo）</option>
              <option value="free">免费体验额度 / 签到送币（free）</option>
              <option value="charity">公益算力扩容通知（charity）</option>
              <option value="maintenance">上游线路升级 / 维护公告（maintenance）</option>
            </select>
          </label>
        </div>
        <div class="row2">
          <label>活动标题（4–60 字）<em>*</em><input name="title" required maxlength="60" placeholder="例如 Claude Code 分组限时 7 折，支持缓存" autocomplete="off"></label>
          <label>有效天数（1–30 天）<input name="days" type="number" min="1" max="30" value="14"></label>
        </div>
        <div class="row2">
          <label>跳转链接（留空则默认站内档案页；外链必须同域 HTTPS）<input name="cta_url" placeholder="https://your-relay.com/topup" autocomplete="off" spellcheck="false"></label>
          <label>商家管理令牌（若已完成在线 KV 认领）<input name="manage_token" type="password" placeholder="agm_...（仅随请求发送，不写入静态页面）" autocomplete="off"></label>
        </div>
        <label>活动详情说明（8–160 字，禁止虚构夸大或密钥）<em>*</em><textarea name="summary" rows="3" required maxlength="160" placeholder="写明适用分组、具体型号、截止日期与规则限制，例如：仅限 claude-vip 分组，2026-12-18 截止，无额外隐藏手续费。"></textarea></label>
        <div class="actions">
          <button type="submit" class="btn primary">校验并提交活动</button>
          <button type="button" class="btn" id="mc-copy-notice" disabled>复制审核归档清单</button>
          <span class="status" id="mc-notice-status" aria-live="polite"></span>
        </div>
        <pre id="mc-notice-out" class="out" hidden></pre>
      </form>
    </div>

    <div id="mc-panel-registry" role="tabpanel" aria-labelledby="mc-tab-registry" hidden>
      {suspended_html}
      <div class="tbl-wrap"><table class="plain">
        <thead><tr><th>站点 / 域名</th><th>合作等级</th><th>所有权核验方式与时间</th><th>已签合规承诺</th><th>当前实测结论</th></tr></thead>
        <tbody>{verified_tbody}</tbody>
      </table></div>
    </div>
  </section>

  <aside class="mc-side-rules" aria-label="入驻与合作硬红线">
    <h3>4 条入驻与合作硬红线</h3>
    <ul>
      <li><b>所有权机检</b>：仅支持 <code>.well-known</code>、DNS TXT 或公告栏挑战码，严禁冒领。</li>
      <li><b>中立零妥协</b>：认领、供 Key 或赞助绝不干涉评分公式、B 级封顶与自然排序。</li>
      <li><b>活动四重约束</b>：每站最多 <b>2</b> 条生效、≤ <b>30 天</b>、外链锁同域、禁密钥与夸大词。</li>
      <li><b>假模型自动熔断</b>：探针检出 <code>fake</code> / <code>suspect</code> 立即停权、吊销活动并全站公示。</li>
    </ul>
    <p class="mc-side-foot muted">查看开源 Price Schema、WAF 放行头或推广位细则：<a href="/submit/">收录与纠错说明 →</a></p>
  </aside>
</div>"""
    site.page(
        "/merchant/",
        "商家入驻认领、合规管理与活动通知发布中心",
        "AI API 中转站站长官方认领域名所有权、签订反造假合规承诺、接入定时实测与发布透明活动通知：严格机检认证、绝不干涉评分排序。",
        body,
        crumbs=[("商家认领与合作", "/merchant/")],
        priority=0.5,
    )


def build_merchants_static_index(
    merchants_map: dict[str, dict[str, Any]],
    notices_list: list[dict[str, Any]],
    verif_map: dict[str, dict[str, Any]],
) -> str:
    """Serialize compact public `/merchants-index.json` consumed by `functions/api/merchant.js`."""
    suspended = sorted({
        dom
        for dom, vr in verif_map.items()
        if str((vr or {}).get("verdict") or "").lower() in ("fake", "suspect")
    } | {
        dom
        for dom, m in merchants_map.items()
        if m.get("status") in ("suspended", "revoked")
    })
    pub_merchants = {
        dom: {
            "domain": m.get("domain") or dom,
            "brand_name": m.get("brand_name") or m.get("name") or dom,
            "status": m.get("status"),
            "tier": m.get("tier"),
            "ownership_proof": {
                "method": (m.get("ownership_proof") or {}).get("method"),
                "verified_at": (m.get("ownership_proof") or {}).get("verified_at"),
            },
        }
        for dom, m in sorted(merchants_map.items())
        if isinstance(m, dict)
    }
    return json.dumps({
        "schema_version": 1,
        "merchants": pub_merchants,
        "notices": [n for n in notices_list if n.get("status") == "approved"],
        "suspended": suspended,
    }, ensure_ascii=False, separators=(",", ":"))
