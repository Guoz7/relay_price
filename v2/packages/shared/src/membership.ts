/**
 * RelayPrice 会员：唯一权益契约。
 * MembershipPage、BusinessInquiryModal、SiteDetailPage、seo.ts、DEFAULT_BUSINESS_CONTACT 均引用此处，
 * 避免多处文案各写各的。
 */
export interface MembershipBenefit {
  id: "vault_alerts" | "shot_archive" | "shield_bypass";
  badge: string;
  title: string;
  shortDesc: string;
  desc: string;
}

export interface MembershipPlan {
  name: string;
  shortName: string;
  price: string;
  priceNumCny: number;
  billingCycle: string;
  monthlyEquiv: string;
  route: string;
  tagline: string;
  summaryLine: string;
  benefits: readonly MembershipBenefit[];
}

export const MEMBERSHIP_PLAN: MembershipPlan = {
  name: "RelayPrice 会员",
  shortName: "会员",
  price: "¥199/年",
  priceNumCny: 199,
  billingCycle: "年付",
  monthlyEquiv: "折合 ¥16.6/月",
  route: "/membership",
  tagline: "面向重度开发者的 Vault 全量预警、实拍快照存档与价格防护逐条查看",
  summaryLine: "含 Vault 全量暗涨/掉线预警与 Webhook 推送、站点实拍快照存档、价格防护收纳站点逐条查看。",
  benefits: [
    {
      id: "vault_alerts",
      badge: "预警",
      title: "Vault 全量暗涨/掉线预警",
      shortDesc: "解除免费版前 3 条预览截断，支持飞书 / 企微 / 钉钉 / HTTPS Webhook 推送",
      desc:
        "解除免费版仅预览前 3 条的截断，覆盖 Vault 内最多 100 个在用渠道站点的暗涨与掉线预警；支持配置飞书、企业微信、钉钉或自定义 HTTPS Webhook 推送，并可在配置时测试连通性。",
    },
    {
      id: "shot_archive",
      badge: "存档",
      title: "站点网页实拍快照历史存档",
      shortDesc: "15 分钟私有签名直链查看已采集站点的价目或入口实拍存档",
      desc:
        "通过 15 分钟有效的私有签名直链，查看已采集站点的公开价目页或入口页实拍快照存档，用于核对站点历史展示内容。",
    },
    {
      id: "shield_bypass",
      badge: "防护",
      title: "价格防护收纳站点逐条查看",
      shortDesc: "会员可逐条展开受市场价格防护规则收纳的观察站点",
      desc:
        "安全预警与合规黑名单永久对所有免费用户开放；会员额外支持逐条展开被市场价格防护规则收纳的观察站点，自行判断是否参考。",
    },
  ],
};
