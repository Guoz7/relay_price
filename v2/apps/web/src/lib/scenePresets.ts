import type { ScenePresetId } from "@relay/shared";

export type SceneId = ScenePresetId | "all";

export type HiddenCostColId = "retry" | "ttft" | "billing" | "compliance";

export interface ScenePreset {
  id: SceneId;
  label: string;
  defaultSort: "value" | "uptime" | "score";
  defaultDir: "desc" | "asc";
  highlight: string;
  pinnedHiddenCols: HiddenCostColId[];
  autoShowHiddenCosts: boolean;
  tone: "blue" | "emerald" | "indigo" | "amber" | "slate";
}

export const SCENE_PRESETS: readonly ScenePreset[] = [
  {
    id: "personal",
    label: "个人性价比",
    defaultSort: "value",
    defaultDir: "desc",
    highlight: "综合性价比排序（稳定性 35% · 延迟 20% · 价格封顶 20% · 信任 15%），已默认过滤极低价高风险通道",
    pinnedHiddenCols: ["retry", "ttft"],
    autoShowHiddenCosts: false,
    tone: "blue",
  },
  {
    id: "production",
    label: "生产主力",
    defaultSort: "uptime",
    defaultDir: "desc",
    highlight: "仅筛选近 30 天可用率 ≥ 99%、非预警的稳健服务，优先关注停服风险与首字体验",
    pinnedHiddenCols: ["retry", "ttft", "billing"],
    autoShowHiddenCosts: true,
    tone: "emerald",
  },
  {
    id: "enterprise",
    label: "企业合规",
    defaultSort: "score",
    defaultDir: "desc",
    highlight: "筛选已登记支持增值税发票与对公采购签约的服务（含平台自营与认证合作站），价格退居次要位置",
    pinnedHiddenCols: ["compliance", "retry", "billing"],
    autoShowHiddenCosts: true,
    tone: "indigo",
  },
  {
    id: "geek",
    label: "极客测试",
    defaultSort: "value",
    defaultDir: "desc",
    highlight: "包含 0 元免费体验与极低价观察通道；所有已知风险与限制分组强制前置警示，不建议直接用于生产流量",
    pinnedHiddenCols: ["billing", "retry"],
    autoShowHiddenCosts: false,
    tone: "amber",
  },
  {
    id: "all",
    label: "全量原始榜",
    defaultSort: "value",
    defaultDir: "desc",
    highlight: "展示全部已收录渠道（含极低价高风险带），不作场景预过滤，透明核查全市场分布",
    pinnedHiddenCols: [],
    autoShowHiddenCosts: false,
    tone: "slate",
  },
] as const;

const VALID_SCENE_IDS = new Set<SceneId>(SCENE_PRESETS.map((p) => p.id));

export function parseSceneId(raw: string | null | undefined): SceneId {
  const clean = (raw || "").trim().toLowerCase() as SceneId;
  return VALID_SCENE_IDS.has(clean) ? clean : "personal";
}

export function getScenePreset(id: SceneId): ScenePreset {
  return SCENE_PRESETS.find((p) => p.id === id) ?? SCENE_PRESETS[0]!;
}
