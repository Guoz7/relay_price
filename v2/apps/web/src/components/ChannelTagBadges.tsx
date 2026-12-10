import { useEffect, useState } from "react";
import { ChevronDown, ChevronUp, Filter, ShieldAlert, ShieldCheck, X } from "lucide-react";
import {
  CHANNEL_TAG_CATALOG,
  CHANNEL_TAG_MAP,
  REVERSE_AND_POOL_EXCLUDE_PRESET,
  REVERSE_AND_SUB_POOL_EXCLUDE_PRESET,
  type ChannelTagId,
  type ChannelTagTone,
} from "@relay/shared";

export const CHANNEL_TONE_IDLE: Record<ChannelTagTone, string> = {
  blue: "border-blue-200/85 bg-blue-50/75 text-blue-700 dark:border-blue-900/70 dark:bg-blue-950/45 dark:text-blue-300",
  cyan: "border-cyan-200/85 bg-cyan-50/75 text-cyan-800 dark:border-cyan-900/70 dark:bg-cyan-950/45 dark:text-cyan-300",
  indigo: "border-indigo-200/85 bg-indigo-50/75 text-indigo-700 dark:border-indigo-900/70 dark:bg-indigo-950/45 dark:text-indigo-300",
  violet: "border-violet-200/85 bg-violet-50/75 text-violet-700 dark:border-violet-900/70 dark:bg-violet-950/45 dark:text-violet-300",
  purple: "border-purple-200/85 bg-purple-50/75 text-purple-700 dark:border-purple-900/70 dark:bg-purple-950/45 dark:text-purple-300",
  orange: "border-orange-200/85 bg-orange-50/80 text-orange-800 dark:border-orange-900/70 dark:bg-orange-950/45 dark:text-orange-300",
  amber: "border-amber-200/85 bg-amber-50/80 text-amber-800 dark:border-amber-900/70 dark:bg-amber-950/45 dark:text-amber-300",
  rose: "border-rose-200/85 bg-rose-50/80 text-rose-700 dark:border-rose-900/70 dark:bg-rose-950/45 dark:text-rose-300",
  emerald: "border-emerald-200/85 bg-emerald-50/80 text-emerald-700 dark:border-emerald-900/70 dark:bg-emerald-950/45 dark:text-emerald-300",
  teal: "border-teal-200/85 bg-teal-50/75 text-teal-700 dark:border-teal-900/70 dark:bg-teal-950/45 dark:text-teal-300",
  sky: "border-sky-200/85 bg-sky-50/75 text-sky-700 dark:border-sky-900/70 dark:bg-sky-950/45 dark:text-sky-300",
  slate: "border-slate-200/90 bg-slate-100/80 text-slate-700 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-300",
};

const CHANNEL_TONE_ACTIVE: Record<ChannelTagTone, string> = {
  blue: "border-blue-600 bg-blue-600 text-white shadow-2xs",
  cyan: "border-cyan-600 bg-cyan-600 text-white shadow-2xs",
  indigo: "border-indigo-600 bg-indigo-600 text-white shadow-2xs",
  violet: "border-violet-600 bg-violet-600 text-white shadow-2xs",
  purple: "border-purple-600 bg-purple-600 text-white shadow-2xs",
  orange: "border-orange-600 bg-orange-600 text-white shadow-2xs",
  amber: "border-amber-600 bg-amber-600 text-white shadow-2xs",
  rose: "border-rose-600 bg-rose-600 text-white shadow-2xs",
  emerald: "border-emerald-600 bg-emerald-600 text-white shadow-2xs",
  teal: "border-teal-600 bg-teal-600 text-white shadow-2xs",
  sky: "border-sky-600 bg-sky-600 text-white shadow-2xs",
  slate: "border-slate-700 bg-slate-700 text-white shadow-2xs",
};

const CHANNEL_DOT_CLS: Record<ChannelTagTone, string> = {
  blue: "bg-blue-500",
  cyan: "bg-cyan-500",
  indigo: "bg-indigo-500",
  violet: "bg-violet-500",
  purple: "bg-purple-500",
  orange: "bg-orange-500",
  amber: "bg-amber-500",
  rose: "bg-rose-500",
  emerald: "bg-emerald-500",
  teal: "bg-teal-500",
  sky: "bg-sky-500",
  slate: "bg-slate-400",
};

const SELF_CLAIM_DISCLAIMER =
  "解析自站方公开分组名、分组描述或模型原始别名（属站点自称来源声明，平台未背书官方身份；真伪与稳定性请结合 L-A 实测核验）";

export function ChannelTagBadges({
  tags,
  max = 3,
  compact = true,
  neutral = false,
  onTagClick,
  activeTags,
}: {
  tags?: readonly ChannelTagId[] | null;
  max?: number;
  compact?: boolean;
  /** When true, render idle chips in neutral slate so self-claimed tags never look platform-verified. */
  neutral?: boolean;
  onTagClick?: (tag: ChannelTagId) => void;
  activeTags?: readonly ChannelTagId[];
}) {
  if (!tags || tags.length === 0) return null;
  const visible = tags.slice(0, max);
  const rest = tags.slice(max);
  const sizeCls = compact ? "px-1.5 py-0.5 text-[10px] leading-none" : "px-2 py-0.5 text-[11px] leading-tight";
  const neutralIdleCls =
    "border-slate-200/85 bg-slate-100/85 text-slate-600 dark:border-slate-700 dark:bg-slate-800/85 dark:text-slate-300";

  return (
    <span className="inline-flex flex-wrap items-center gap-1">
      {visible.map((id) => {
        const meta = CHANNEL_TAG_MAP[id];
        if (!meta) return null;
        const isActive = Boolean(activeTags?.includes(id));
        const cls = isActive ? CHANNEL_TONE_ACTIVE[meta.tone] : neutral ? neutralIdleCls : CHANNEL_TONE_IDLE[meta.tone];
        const title = `${meta.label}（站方自报）· ${SELF_CLAIM_DISCLAIMER}`;
        if (onTagClick) {
          return (
            <button
              key={id}
              type="button"
              onClick={(e) => {
                e.stopPropagation();
                onTagClick(id);
              }}
              title={`${title}（点击立即按此渠道筛选）`}
              className={`inline-flex items-center whitespace-nowrap rounded border font-medium transition-opacity hover:opacity-85 ${sizeCls} ${cls}`}
            >
              {compact ? meta.shortLabel : meta.label}
            </button>
          );
        }
        return (
          <span
            key={id}
            title={title}
            className={`inline-flex items-center whitespace-nowrap rounded border font-medium ${sizeCls} ${cls}`}
          >
            {compact ? meta.shortLabel : meta.label}
          </span>
        );
      })}
      {rest.length > 0 && (
        <span
          title={`其余渠道标签：${rest.map((id) => CHANNEL_TAG_MAP[id]?.label || id).join("、")}（${SELF_CLAIM_DISCLAIMER}）`}
          className={`inline-flex items-center whitespace-nowrap rounded border border-slate-200/80 bg-slate-50 font-medium text-slate-500 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-400 ${sizeCls}`}
        >
          +{rest.length}
        </span>
      )}
    </span>
  );
}

const CORE_SOURCE_IDS: readonly ChannelTagId[] = [
  "official_direct",
  "cloud_enterprise",
  "aistudio",
  "ccmax_pool",
  "codex_pool",
  "kiro",
  "ide_proxy",
  "antigravity",
  "cli_channel",
  "official_reverse",
  "promo_mix",
  "welfare_free",
];

const EXTRA_ATTR_IDS: readonly ChannelTagId[] = ["high_cache", "anti_trunc", "no_distill"];

function arraysEqualSet(a: readonly ChannelTagId[], b: readonly ChannelTagId[]): boolean {
  if (a.length !== b.length) return false;
  const setA = new Set(a);
  return b.every((x) => setA.has(x));
}

export function ChannelFilterBar({
  includeTags,
  excludeTags,
  counts,
  onChangeInclude,
  onChangeExclude,
  onlyCheckin,
  onlyOauth,
  onToggleCheckin,
  onToggleOauth,
  scopeLabel = "渠道来源",
  collapsible = true,
  defaultExpanded = false,
  embedded = false,
}: {
  includeTags: ChannelTagId[];
  excludeTags: ChannelTagId[];
  counts?: Record<string, number> | null;
  onChangeInclude: (next: ChannelTagId[]) => void;
  onChangeExclude: (next: ChannelTagId[]) => void;
  onlyCheckin?: boolean;
  onlyOauth?: boolean;
  onToggleCheckin?: () => void;
  onToggleOauth?: () => void;
  scopeLabel?: string;
  collapsible?: boolean;
  defaultExpanded?: boolean;
  embedded?: boolean;
}) {
  const [mode, setMode] = useState<"include" | "exclude">("include");
  const [showAttrs, setShowAttrs] = useState(false);

  const hasActive =
    includeTags.length > 0 || excludeTags.length > 0 || Boolean(onlyCheckin) || Boolean(onlyOauth);

  const [isExpanded, setIsExpanded] = useState(!collapsible || defaultExpanded || hasActive);

  useEffect(() => {
    if (collapsible && hasActive) {
      setIsExpanded(true);
    }
  }, [collapsible, hasActive]);

  const toggleTag = (id: ChannelTagId) => {
    if (mode === "include") {
      if (includeTags.includes(id)) {
        onChangeInclude(includeTags.filter((x) => x !== id));
      } else {
        onChangeInclude([...includeTags, id]);
        if (excludeTags.includes(id)) {
          onChangeExclude(excludeTags.filter((x) => x !== id));
        }
      }
    } else {
      if (excludeTags.includes(id)) {
        onChangeExclude(excludeTags.filter((x) => x !== id));
      } else {
        onChangeExclude([...excludeTags, id]);
        if (includeTags.includes(id)) {
          onChangeInclude(includeTags.filter((x) => x !== id));
        }
      }
    }
  };

  const isNoReversePreset = arraysEqualSet(excludeTags, REVERSE_AND_POOL_EXCLUDE_PRESET);
  const isNoReverseAndPoolPreset = arraysEqualSet(excludeTags, REVERSE_AND_SUB_POOL_EXCLUDE_PRESET);
  const isOfficialCloudPreset = arraysEqualSet(includeTags, ["official_direct", "cloud_enterprise"]);

  const toggleNoReversePreset = () => {
    if (isNoReversePreset) {
      onChangeExclude([]);
    } else {
      onChangeExclude([...REVERSE_AND_POOL_EXCLUDE_PRESET]);
      onChangeInclude(includeTags.filter((t) => !REVERSE_AND_POOL_EXCLUDE_PRESET.includes(t)));
    }
  };

  const toggleNoReverseAndPoolPreset = () => {
    if (isNoReverseAndPoolPreset) {
      onChangeExclude([]);
    } else {
      onChangeExclude([...REVERSE_AND_SUB_POOL_EXCLUDE_PRESET]);
      onChangeInclude(includeTags.filter((t) => !REVERSE_AND_SUB_POOL_EXCLUDE_PRESET.includes(t)));
    }
  };

  const toggleOfficialCloudPreset = () => {
    if (isOfficialCloudPreset) {
      onChangeInclude([]);
    } else {
      onChangeInclude(["official_direct", "cloud_enterprise"]);
      onChangeExclude(excludeTags.filter((t) => t !== "official_direct" && t !== "cloud_enterprise"));
    }
  };

  const activeTagCount = includeTags.length + excludeTags.length + (onlyCheckin ? 1 : 0) + (onlyOauth ? 1 : 0);

  const visibleIds: readonly ChannelTagId[] = showAttrs
    ? [...CORE_SOURCE_IDS, ...EXTRA_ATTR_IDS]
    : CORE_SOURCE_IDS;

  const extraAttrCount = EXTRA_ATTR_IDS.reduce((sum, id) => sum + (counts?.[id] ?? 0), 0);

  const clearAll = () => {
    onChangeInclude([]);
    onChangeExclude([]);
    if (onlyCheckin && onToggleCheckin) onToggleCheckin();
    if (onlyOauth && onToggleOauth) onToggleOauth();
  };

  const idlePillCls =
    "border-slate-200/85 bg-white text-slate-600 hover:border-slate-300 hover:text-slate-900 dark:border-slate-700/80 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-white";

  // Calm single-line collapsed bar (default when no channel filter is active)
  if (collapsible && !isExpanded) {
    return (
      <div
        className={
          embedded
            ? "py-0.5"
            : "border-b border-slate-100 bg-slate-50/40 px-3.5 py-1.5 dark:border-slate-800/80 dark:bg-slate-950/25"
        }
      >
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex shrink-0 items-center gap-1 text-[11px] font-semibold text-slate-400 dark:text-slate-500"
            title={SELF_CLAIM_DISCLAIMER}
          >
            <Filter className="h-3 w-3" />
            <span>{scopeLabel}</span>
          </span>

          <button
            type="button"
            onClick={toggleOfficialCloudPreset}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isOfficialCloudPreset ? "border-blue-600 bg-blue-600 text-white font-semibold" : idlePillCls
            }`}
            title="只看分组标明官转/直连或 AWS/Vertex/Azure 云端企业的站点"
          >
            <ShieldCheck className={`h-3 w-3 shrink-0 ${isOfficialCloudPreset ? "text-white" : "text-blue-500/80"}`} />
            <span>仅自称官转/云端</span>
          </button>

          <button
            type="button"
            onClick={toggleNoReversePreset}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isNoReversePreset ? "border-rose-600 bg-rose-600 text-white font-semibold" : idlePillCls
            }`}
            title="一键排除 Kiro、Cursor/Cline IDE反代、反重力、CLI 与官逆/网页逆向渠道"
          >
            <ShieldAlert className={`h-3 w-3 shrink-0 ${isNoReversePreset ? "text-white" : "text-rose-500/80"}`} />
            <span>排除反代/Kiro</span>
          </button>

          <button
            type="button"
            onClick={toggleNoReverseAndPoolPreset}
            className={`inline-flex items-center whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isNoReverseAndPoolPreset ? "border-rose-700 bg-rose-700 text-white font-semibold" : idlePillCls
            }`}
            title="同时排除 Kiro/反代/反重力/IDE/CLI 以及 CCMax/Codex 订阅号池"
          >
            <span>排除反代+号池</span>
          </button>

          {onToggleCheckin && (
            <button
              type="button"
              onClick={onToggleCheckin}
              className={`inline-flex items-center whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                onlyCheckin ? "border-emerald-600 bg-emerald-600 text-white font-semibold" : idlePillCls
              }`}
              title="只看 /api/status 探测确认开启每日签到功能的站点"
            >
              可每日签到
            </button>
          )}

          {onToggleOauth && (
            <button
              type="button"
              onClick={onToggleOauth}
              className={`inline-flex items-center whitespace-nowrap rounded border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                onlyOauth ? "border-indigo-600 bg-indigo-600 text-white font-semibold" : idlePillCls
              }`}
              title="只看支持 GitHub / LinuxDO / Telegram / 微信一键快捷登录的站点"
            >
              支持快捷登录
            </button>
          )}

          <button
            type="button"
            onClick={() => setIsExpanded(true)}
            className="ml-auto inline-flex items-center gap-1 whitespace-nowrap rounded border border-slate-200/85 bg-white px-2 py-0.5 text-[11px] font-medium text-slate-600 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300 dark:hover:text-blue-400"
            title={`展开全部 15 类渠道标签（包含/排除筛选）· ${SELF_CLAIM_DISCLAIMER}`}
          >
            <span>展开 15 类渠道</span>
            {activeTagCount > 0 && (
              <span className="inline-flex h-4 min-w-[16px] items-center justify-center rounded-full bg-blue-600 px-1 text-[10px] font-semibold text-white tnum">
                {activeTagCount}
              </span>
            )}
            <ChevronDown className="h-3 w-3" />
          </button>
        </div>
      </div>
    );
  }

  // Expanded calm monochrome 15-tag channel matrix
  return (
    <div
      className={
        embedded
          ? "rounded-lg border border-slate-200/80 bg-white/90 px-3 py-2 dark:border-slate-800 dark:bg-slate-900/80"
          : "border-b border-slate-100 bg-slate-50/45 px-3.5 py-2 dark:border-slate-800/80 dark:bg-slate-950/30"
      }
    >
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div className="flex flex-wrap items-center gap-1.5">
          <span
            className="inline-flex items-center gap-1 text-[11px] font-semibold text-slate-500 dark:text-slate-400"
            title={SELF_CLAIM_DISCLAIMER}
          >
            <Filter className="h-3 w-3 text-slate-400" />
            <span>{scopeLabel}</span>
          </span>

          {/* Mode switch: Include vs Exclude */}
          <div className="inline-flex rounded-md border border-slate-200/90 bg-white p-0.5 text-[10.5px] dark:border-slate-700 dark:bg-slate-900">
            <button
              type="button"
              onClick={() => setMode("include")}
              className={`rounded px-1.5 py-0.5 font-semibold transition-colors ${
                mode === "include"
                  ? "bg-blue-600 text-white"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
              title="点击下方标签：只看包含所选渠道的站点"
            >
              包含
            </button>
            <button
              type="button"
              onClick={() => setMode("exclude")}
              className={`rounded px-1.5 py-0.5 font-semibold transition-colors ${
                mode === "exclude"
                  ? "bg-rose-600 text-white"
                  : "text-slate-500 hover:text-slate-800 dark:text-slate-400 dark:hover:text-slate-200"
              }`}
              title="点击下方标签：排除不想用的渠道（如 Kiro / 反重力 / 官逆）"
            >
              排除
            </button>
          </div>

          <button
            type="button"
            onClick={toggleOfficialCloudPreset}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isOfficialCloudPreset ? "border-blue-600 bg-blue-600 text-white font-semibold" : idlePillCls
            }`}
            title="只看分组标明官转/直连或 AWS/Vertex/Azure 云端企业的站点"
          >
            <ShieldCheck className={`h-3 w-3 shrink-0 ${isOfficialCloudPreset ? "text-white" : "text-blue-500/80"}`} />
            <span>仅自称官转/云端</span>
          </button>

          <button
            type="button"
            onClick={toggleNoReversePreset}
            className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isNoReversePreset ? "border-rose-600 bg-rose-600 text-white font-semibold" : idlePillCls
            }`}
            title="一键排除 Kiro、Cursor/Cline IDE反代、反重力、CLI 与官逆/网页逆向渠道"
          >
            <ShieldAlert className={`h-3 w-3 shrink-0 ${isNoReversePreset ? "text-white" : "text-rose-500/80"}`} />
            <span>排除反代/Kiro</span>
          </button>

          <button
            type="button"
            onClick={toggleNoReverseAndPoolPreset}
            className={`inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
              isNoReverseAndPoolPreset ? "border-rose-700 bg-rose-700 text-white font-semibold" : idlePillCls
            }`}
            title="同时排除 Kiro/反代/反重力/IDE/CLI 以及 CCMax/Codex 订阅号池"
          >
            <span>排除反代+号池</span>
          </button>

          {onToggleCheckin && (
            <button
              type="button"
              onClick={onToggleCheckin}
              className={`inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                onlyCheckin ? "border-emerald-600 bg-emerald-600 text-white font-semibold" : idlePillCls
              }`}
              title="只看 /api/status 探测确认开启每日签到功能的站点"
            >
              可每日签到
            </button>
          )}

          {onToggleOauth && (
            <button
              type="button"
              onClick={onToggleOauth}
              className={`inline-flex items-center whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-colors ${
                onlyOauth ? "border-indigo-600 bg-indigo-600 text-white font-semibold" : idlePillCls
              }`}
              title="只看支持 GitHub / LinuxDO / Telegram / 微信一键快捷登录的站点"
            >
              支持快捷登录
            </button>
          )}
        </div>

        <div className="flex items-center gap-2 text-[10.5px] text-slate-400">
          <span className="hidden lg:inline" title={SELF_CLAIM_DISCLAIMER}>
            解析自站方公开分组名/描述（属自称声明）
          </span>
          {hasActive && (
            <button
              type="button"
              onClick={clearAll}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 font-semibold text-rose-600 hover:bg-rose-50 dark:text-rose-400 dark:hover:bg-rose-950/40"
            >
              <X className="h-3 w-3" />
              <span>清空</span>
            </button>
          )}
          {collapsible && (
            <button
              type="button"
              onClick={() => setIsExpanded(false)}
              className="inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10.5px] font-medium text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:text-slate-500 dark:hover:bg-slate-800"
              title="收起 15 类渠道标签面板"
            >
              <ChevronUp className="h-3 w-3" />
              <span>收起</span>
            </button>
          )}
        </div>
      </div>

      {/* Calm Monochrome Tag Pills with 6px Semantic Dots (color lights up ONLY when active) */}
      <div className="mt-1.5 flex flex-wrap items-center gap-1 tnum">
        {visibleIds.map((id) => {
          const meta = CHANNEL_TAG_MAP[id];
          if (!meta) return null;
          const cnt = counts ? (counts[id] ?? 0) : null;
          const isIncluded = includeTags.includes(id);
          const isExcluded = excludeTags.includes(id);
          if (cnt === 0 && !isIncluded && !isExcluded && EXTRA_ATTR_IDS.includes(id)) {
            return null;
          }
          const baseCls = isIncluded
            ? CHANNEL_TONE_ACTIVE[meta.tone]
            : isExcluded
              ? "border-rose-500 bg-rose-50 text-rose-700 line-through dark:border-rose-700 dark:bg-rose-950/50 dark:text-rose-300"
              : cnt === 0
                ? "border-dashed border-slate-200 bg-white/50 text-slate-400 dark:border-slate-800 dark:bg-slate-900/40 dark:text-slate-600"
                : idlePillCls;

          return (
            <button
              key={id}
              type="button"
              onClick={() => toggleTag(id)}
              title={
                isExcluded
                  ? `已排除「${meta.label}」，点击取消排除`
                  : isIncluded
                    ? `已选「${meta.label}」，点击取消`
                    : `${mode === "include" ? "点击只看" : "点击排除"}「${meta.label}」· ${SELF_CLAIM_DISCLAIMER}`
              }
              className={`inline-flex items-center gap-1 whitespace-nowrap rounded-md border px-2 py-0.5 text-[11px] font-medium transition-all ${baseCls}`}
            >
              {isExcluded && <span className="no-underline font-bold">✕</span>}
              {!isIncluded && !isExcluded && (
                <span
                  className={`h-1.5 w-1.5 shrink-0 rounded-full ${
                    cnt === 0 ? "bg-slate-300 dark:bg-slate-700" : `${CHANNEL_DOT_CLS[meta.tone]} opacity-70`
                  }`}
                />
              )}
              <span>{meta.shortLabel}</span>
              {cnt !== null && (
                <span className={`text-[10px] ${isIncluded ? "text-white/85" : "opacity-60"}`}>{cnt}</span>
              )}
            </button>
          );
        })}

        {extraAttrCount > 0 && (
          <button
            type="button"
            onClick={() => setShowAttrs((v) => !v)}
            className="inline-flex items-center rounded-md border border-slate-200/85 bg-white px-1.5 py-0.5 text-[10.5px] font-medium text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-400"
          >
            {showAttrs ? "收起属性" : `+更多属性 (${extraAttrCount})`}
          </button>
        )}
      </div>

      {(includeTags.length > 0 || excludeTags.length > 0) && (
        <div className="mt-1.5 flex flex-wrap items-center gap-1.5 text-[10.5px]">
          {includeTags.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1 text-blue-700 dark:text-blue-300">
              <span className="font-semibold">仅看：</span>
              {includeTags.map((id) => (
                <button
                  key={`inc-${id}`}
                  type="button"
                  onClick={() => onChangeInclude(includeTags.filter((x) => x !== id))}
                  className="inline-flex items-center gap-0.5 rounded bg-blue-100/90 px-1.5 py-0.5 font-medium text-blue-800 hover:bg-blue-200/80 dark:bg-blue-950/70 dark:text-blue-200"
                >
                  <span>{CHANNEL_TAG_MAP[id]?.label || id}</span>
                  <X className="h-2.5 w-2.5" />
                </button>
              ))}
            </span>
          )}
          {excludeTags.length > 0 && (
            <span className="inline-flex flex-wrap items-center gap-1 text-rose-700 dark:text-rose-300">
              <span className="font-semibold">已排除：</span>
              {excludeTags.map((id) => (
                <button
                  key={`exc-${id}`}
                  type="button"
                  onClick={() => onChangeExclude(excludeTags.filter((x) => x !== id))}
                  className="inline-flex items-center gap-0.5 rounded bg-rose-100/90 px-1.5 py-0.5 font-medium text-rose-800 hover:bg-rose-200/80 dark:bg-rose-950/70 dark:text-rose-200"
                >
                  <span>{CHANNEL_TAG_MAP[id]?.shortLabel || id}</span>
                  <X className="h-2.5 w-2.5" />
                </button>
              ))}
            </span>
          )}
        </div>
      )}
    </div>
  );
}

export { CHANNEL_TAG_CATALOG };
