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
  const clean = (raw || "").trim().toLowerCase();
  if (clean === "reliable" || clean === "steady" || clean === "stable") return "production";
  return VALID_SCENE_IDS.has(clean as SceneId) ? (clean as SceneId) : "personal";
}

export function getScenePreset(id: SceneId): ScenePreset {
  return SCENE_PRESETS.find((p) => p.id === id) ?? SCENE_PRESETS[0]!;
}

export type ToolIntentId = "claude-code" | "codex" | "cursor" | "openclaw" | "image" | "chat";
export type GoalModeId = "stable" | "save" | "backup";

export interface ToolIntentPreset {
  id: ToolIntentId;
  label: string;
  shortDesc: string;
  defaultModel: string;
  kind: "token" | "call";
  requireAnthropic: boolean;
  protocolLabel: string;
  setupClient: "claude-code" | "codex" | "cursor" | "openclaw" | "cherry" | "openai";
  setupProtocol: "anthropic" | "responses" | "openai";
}

export const TOOL_INTENT_PRESETS: readonly ToolIntentPreset[] = [
  {
    id: "claude-code",
    label: "Claude Code",
    shortDesc: "强制筛选原生 Anthropic Messages 协议，避免配好报错",
    defaultModel: "claude-sonnet-5-5",
    kind: "token",
    requireAnthropic: true,
    protocolLabel: "Anthropic Messages",
    setupClient: "claude-code",
    setupProtocol: "anthropic",
  },
  {
    id: "codex",
    label: "Codex CLI",
    shortDesc: "优先 GPT-6.3 Astra 与 OpenAI Responses 兼容通道",
    defaultModel: "gpt-6.3-astra",
    kind: "token",
    requireAnthropic: false,
    protocolLabel: "OpenAI Responses",
    setupClient: "codex",
    setupProtocol: "responses",
  },
  {
    id: "cursor",
    label: "Cursor / IDE",
    shortDesc: "通用 OpenAI 兼容编程接口，支持 Claude / GPT 主力切换",
    defaultModel: "claude-sonnet-5-5",
    kind: "token",
    requireAnthropic: false,
    protocolLabel: "OpenAI 兼容",
    setupClient: "cursor",
    setupProtocol: "openai",
  },
  {
    id: "openclaw",
    label: "OpenClaw / Agent",
    shortDesc: "高性价比长上下文与工具调用，默认 DeepSeek 主力",
    defaultModel: "deepseek-v4.1-flash",
    kind: "token",
    requireAnthropic: false,
    protocolLabel: "OpenAI / 工具调用",
    setupClient: "openclaw",
    setupProtocol: "openai",
  },
  {
    id: "image",
    label: "AI 生图 (按张)",
    shortDesc: "自动切按次/按张计费，默认 Seedream 5.5",
    defaultModel: "seedream-5.5",
    kind: "call",
    requireAnthropic: false,
    protocolLabel: "按张 / 按次",
    setupClient: "openai",
    setupProtocol: "openai",
  },
  {
    id: "chat",
    label: "日常聊天",
    shortDesc: "DeepSeek / 轻量问答性价比优先",
    defaultModel: "deepseek-v4.1-flash",
    kind: "token",
    requireAnthropic: false,
    protocolLabel: "OpenAI Chat",
    setupClient: "cherry",
    setupProtocol: "openai",
  },
] as const;

export interface GoalModePreset {
  id: GoalModeId;
  label: string;
  desc: string;
  scene: SceneId;
  sort: "score" | "uptime" | "price" | "value";
  dir: "desc" | "asc";
  onlyClean: boolean;
  onlyLowTrial: boolean;
}

export const GOAL_MODE_PRESETS: readonly GoalModePreset[] = [
  {
    id: "stable",
    label: "口碑大站",
    desc: "高流量与高口碑优先，30天在线 ≥99%、干净默认组",
    scene: "production",
    sort: "score",
    dir: "desc",
    onlyClean: true,
    onlyLowTrial: false,
  },
  {
    id: "save",
    label: "常规最低价",
    desc: "同模型按实付单价由低到高，已过滤极低价风险",
    scene: "personal",
    sort: "price",
    dir: "asc",
    onlyClean: false,
    onlyLowTrial: false,
  },
  {
    id: "backup",
    label: "低门槛先试",
    desc: "性价比排序 + 起充 ≤¥10 或可免试",
    scene: "personal",
    sort: "value",
    dir: "desc",
    onlyClean: false,
    onlyLowTrial: true,
  },
] as const;

export function parseToolIntentId(raw: string | null | undefined): ToolIntentId | null {
  const clean = (raw || "").trim().toLowerCase() as ToolIntentId;
  return TOOL_INTENT_PRESETS.some((t) => t.id === clean) ? clean : null;
}

export function getToolIntentPreset(id: ToolIntentId | null | undefined): ToolIntentPreset | null {
  if (!id) return null;
  return TOOL_INTENT_PRESETS.find((t) => t.id === id) ?? null;
}

export function parseGoalModeId(raw: string | null | undefined): GoalModeId | null {
  const clean = (raw || "").trim().toLowerCase() as GoalModeId;
  return GOAL_MODE_PRESETS.some((g) => g.id === clean) ? clean : null;
}

export function getGoalModePreset(id: GoalModeId | null | undefined): GoalModePreset | null {
  if (!id) return null;
  return GOAL_MODE_PRESETS.find((g) => g.id === id) ?? null;
}
