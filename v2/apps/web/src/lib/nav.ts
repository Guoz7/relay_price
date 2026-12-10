/**
 * 全站导航单一数据源：顶栏 / 移动横滑 / 移动抽屉 / 页脚 / 选站页内分段导航共用。
 * 新增或改名入口只改这里，不要在组件里再写一份链接表。
 */

export interface PrimaryNavItem {
  href: string;
  label: string;
  isActive: (loc: string) => boolean;
}

export interface SelectionTab {
  href: string;
  label: string;
  isActive: (loc: string) => boolean;
}

export interface SecondaryLink {
  href: string;
  label: string;
  /** 仅页脚展示（例如运维后台），不进移动抽屉 */
  footerOnly?: boolean;
}

/** 「选站」支柱覆盖的所有路径前缀 / 精确路径。 */
export function isSelectionPath(loc: string): boolean {
  return (
    loc === "/" ||
    loc.startsWith("/stations") ||
    loc.startsWith("/models") ||
    loc.startsWith("/model/") ||
    loc.startsWith("/site/") ||
    loc.startsWith("/s/") ||
    loc.startsWith("/compare")
  );
}

/** 「实测广场」支柱覆盖的路径：综合证据流 / 避坑红黑榜 / 调价监控。 */
export function isCommunityPath(loc: string): boolean {
  return loc.startsWith("/community") || loc.startsWith("/trust") || loc.startsWith("/changes");
}

/** 顶栏 4 根支柱：选站 / 自营 API / 实测广场 / 企业采购。工具类入口不进顶栏。 */
export const PRIMARY_NAV: readonly PrimaryNavItem[] = [
  { href: "/", label: "选站", isActive: isSelectionPath },
  {
    href: "/api",
    label: "自营 API",
    isActive: (loc) => loc === "/api" || loc.startsWith("/api/"),
  },
  { href: "/community", label: "实测广场", isActive: isCommunityPath },
  {
    href: "/business",
    label: "企业采购",
    isActive: (loc) => loc.startsWith("/business"),
  },
];

/** 选站页内 3 个视图切换（避坑红黑榜、调价监控归入「实测广场」）。 */
export const SELECTION_TABS: readonly SelectionTab[] = [
  {
    href: "/",
    label: "按模型选站",
    isActive: (loc) => loc === "/" || loc.startsWith("/model/"),
  },
  { href: "/stations", label: "三旗舰横评", isActive: (loc) => loc.startsWith("/stations") },
  { href: "/models", label: "全模型库", isActive: (loc) => loc.startsWith("/models") },
];

/** 次级入口配置表：页脚与移动抽屉「更多」都从这里推导。 */
const SECONDARY_LINKS: readonly SecondaryLink[] = [
  // 选站视图（不重复「按模型选站」，它就是首页）
  ...SELECTION_TABS.filter((t) => t.href !== "/").map(({ href, label }) => ({ href, label })),
  // 实测广场分组（顶栏只有「实测广场」一项，其余两个视图在页脚与移动菜单显式保留）
  { href: "/trust", label: "避坑红黑榜" },
  { href: "/changes", label: "调价监控" },
  // 工具
  { href: "/playground", label: "实测沙盒" },
  { href: "/setup", label: "10秒配置" },
  { href: "/verify", label: "我的 Key 工作台" },
  // 治理与合作
  { href: "/governance", label: "治理与透明度" },
  { href: "/merchant", label: "商家认领" },
  { href: "/advertise", label: "认证与合作" },
  { href: "/submit", label: "提交收录 / 纠错" },
  { href: "/about", label: "评分方法" },
  { href: "/admin", label: "数据治理台", footerOnly: true },
];

/** 页脚：4 根支柱 + 全部次级入口。 */
export const FOOTER_LINKS: readonly SecondaryLink[] = [
  ...PRIMARY_NAV.map(({ href, label }) => ({ href, label })),
  ...SECONDARY_LINKS,
];

/** 移动抽屉「更多」：核心入口之外的次级入口（不含 footerOnly）。 */
export const MOBILE_EXTRA_LINKS: readonly SecondaryLink[] = SECONDARY_LINKS.filter((l) => !l.footerOnly);
