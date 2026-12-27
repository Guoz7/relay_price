/**
 * 全站导航单一数据源：顶栏 / 移动横滑 / 移动抽屉 / 页脚 / 页内分段导航共用。
 * 新增或改名入口只改这里，不要在组件里再写一份链接表。
 */

export interface PrimaryNavItem {
  href: string;
  label: string;
  isActive: (loc: string) => boolean;
}

export interface SubNavTab {
  href: string;
  label: string;
  isActive: (loc: string) => boolean;
}

export type SelectionTab = SubNavTab;

export interface SecondaryLink {
  href: string;
  label: string;
  /** 仅页脚展示（例如运维后台），不进移动抽屉 */
  footerOnly?: boolean;
}

/** 「选站」支柱覆盖的所有路径前缀 / 精确路径（含避坑红黑榜与调价监控）。 */
export function isSelectionPath(loc: string): boolean {
  return (
    loc === "/" ||
    loc.startsWith("/stations") ||
    loc.startsWith("/models") ||
    loc.startsWith("/uncensored") ||
    loc.startsWith("/model/") ||
    loc.startsWith("/site/") ||
    loc.startsWith("/s/") ||
    loc.startsWith("/compare") ||
    loc.startsWith("/trust") ||
    loc.startsWith("/changes") ||
    (import.meta.env.DEV && loc.startsWith("/procurement/"))
  );
}

/** 「公益免费」支柱覆盖的路径。 */
export function isFreePath(loc: string): boolean {
  return loc === "/free" || loc.startsWith("/free/");
}

/** 「实测与配端」公共工具支柱覆盖的路径（私人密码本已收口至右上角用户账户中心）。 */
export function isToolsPath(loc: string): boolean {
  return loc.startsWith("/playground") || loc.startsWith("/setup") || loc.startsWith("/community");
}

/** 「实测证据流」次级路径（从顶栏降级，保留路由与站内入口）。 */
export function isCommunityPath(loc: string): boolean {
  return loc.startsWith("/community");
}

/** 顶栏 4 根核心公共支柱：选站 / 公益免费 / 自营 API / 实测与配端（个人密码本、余额与充值归口右上角用户中心）。 */
export const PRIMARY_NAV: readonly PrimaryNavItem[] = [
  { href: "/", label: "选站", isActive: isSelectionPath },
  { href: "/free", label: "公益免费", isActive: isFreePath },
  {
    href: "/api",
    label: "自营 API",
    isActive: (loc) => loc === "/api" || loc.startsWith("/api/") || loc === "/console" || loc.startsWith("/console/"),
  },
  { href: "/playground", label: "实测与配端", isActive: isToolsPath },
];

/** 选站页内 5 个视图切换（收回避坑红黑榜与调价监控）。 */
export const SELECTION_TABS: readonly SubNavTab[] = [
  {
    href: "/",
    label: "按模型选站",
    isActive: (loc) => loc === "/" || loc.startsWith("/model/"),
  },
  { href: "/stations", label: "三旗舰横评", isActive: (loc) => loc.startsWith("/stations") },
  { href: "/models", label: "全模型库", isActive: (loc) => loc.startsWith("/models") },
  { href: "/uncensored", label: "无审查模型", isActive: (loc) => loc.startsWith("/uncensored") },
  { href: "/trust", label: "避坑红黑榜", isActive: (loc) => loc.startsWith("/trust") },
  { href: "/changes", label: "调价监控", isActive: (loc) => loc.startsWith("/changes") },
];

/** 工具页内 3 个高频切换（密码本归口右上角用户中心，保留此处页内互通）。 */
export const TOOLS_TABS: readonly SubNavTab[] = [
  { href: "/verify", label: "密码本 & Key 舱", isActive: (loc) => loc.startsWith("/verify") },
  { href: "/playground", label: "实测沙盒", isActive: (loc) => loc.startsWith("/playground") },
  { href: "/setup", label: "10秒配置", isActive: (loc) => loc.startsWith("/setup") },
];

/** 次级入口配置表：页脚与移动抽屉「更多」都从这里推导。 */
const SECONDARY_LINKS: readonly SecondaryLink[] = [
  // 选站视图（不重复「按模型选站」，它就是首页）
  ...SELECTION_TABS.filter((t) => t.href !== "/").map(({ href, label }) => ({ href, label })),
  // 密码本与工具（不重复「密码本 & Key 舱」，它是一级入口默认页）
  ...TOOLS_TABS.filter((t) => t.href !== "/verify").map(({ href, label }) => ({ href, label })),
  // 降级的证据流与团队对接入口
  { href: "/community", label: "实测证据流" },
  { href: "/business", label: "企业采购" },
  { href: "/partner", label: "合伙人计划" },
  // 治理与合作
  { href: "/governance", label: "治理与透明度" },
  { href: "/merchant", label: "商家认领" },
  { href: "/advertise", label: "认证与合作" },
  { href: "/submit", label: "提交收录 / 纠错" },
  { href: "/about", label: "评分方法" },
  { href: "/admin", label: "数据治理台", footerOnly: true },
];

/** 页脚：精简为单行高频入口（完整次级入口仍在导航与移动抽屉中可直达）。 */
export const FOOTER_LINKS: readonly SecondaryLink[] = [
  { href: "/models", label: "全模型库" },
  { href: "/uncensored", label: "无审查模型" },
  { href: "/trust", label: "避坑红黑榜" },
  { href: "/business", label: "企业采购" },
  { href: "/partner", label: "合伙人计划" },
  { href: "/setup", label: "10秒配置" },
  { href: "/about", label: "评分方法" },
  { href: "/advertise", label: "认证与合作" },
  { href: "/submit", label: "提交收录" },
  { href: "/admin", label: "管理台", footerOnly: true },
];

/** 移动抽屉「更多」：核心入口之外的次级入口（不含 footerOnly）。 */
export const MOBILE_EXTRA_LINKS: readonly SecondaryLink[] = SECONDARY_LINKS.filter((l) => !l.footerOnly);
