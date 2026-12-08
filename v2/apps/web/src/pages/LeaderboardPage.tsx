import { useState } from "react";
import { useQuery, keepPreviousData } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertTriangle,
  Camera,
  Check,
  ChevronLeft,
  ChevronRight,
  ExternalLink,
  Flame,
  Grid2x2,
  Info,
  MessageSquare,
  Search,
  ShieldCheck,
  Star,
  X,
} from "lucide-react";
import { fmtMoney, fmtRank, fmtSecZh, formatRelativeTime, stationMonogram } from "@relay/shared";
import { fetchLeaderboard, type LeaderboardQuote, type LeaderboardRow } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { ReviewDrawer } from "../components/ReviewDrawer";

const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];

function FlagshipPriceStack({ row, mode }: { row: LeaderboardRow; mode: "month" | "token" }) {
  const items: Array<{ tag: string; q: LeaderboardQuote | null }> = [
    { tag: "Claude", q: row.claude },
    { tag: "GPT", q: row.gpt },
    { tag: "DeepSeek", q: row.deepseek },
  ];
  const tp = row.topupPrice;
  const isDiscount = tp != null && tp <= 2.5;
  const isUltraLow = (row.claude != null && row.claude.mon < 8) || (row.gpt != null && row.gpt.mon < 5);
  return (
    <div className="space-y-1 tnum">
      {items.map(({ tag, q }) => (
        <div key={tag} className="flex items-baseline justify-between gap-2.5 text-[13px] leading-[1.45]">
          <span className="w-[60px] shrink-0 text-[12px] font-medium text-slate-500 dark:text-slate-400">{tag}</span>
          {q ? (
            mode === "month" ? (
              <span className="font-semibold text-rose-600 dark:text-rose-400">
                {fmtMoney(q.mon)}
                <span className="ml-0.5 text-[11.5px] font-normal text-slate-400">/月</span>
              </span>
            ) : (
              <span className="font-semibold text-rose-600 dark:text-rose-400">
                {fmtMoney(q.inCny)}
                <span className="text-[11.5px] font-normal text-slate-400"> / {fmtMoney(q.outCny)}</span>
              </span>
            )
          ) : (
            <span className="text-[12px] text-slate-300 dark:text-slate-700">—</span>
          )}
        </div>
      ))}
      <div className="mt-1.5 flex flex-wrap items-center gap-1.5 border-t border-slate-100 pt-1.5 text-[11.5px] dark:border-slate-800/80">
        {tp != null ? (
          <span
            className={
              isDiscount
                ? "font-medium text-emerald-700 dark:text-emerald-400"
                : "text-slate-500 dark:text-slate-400"
            }
          >
            充 ¥{Number(tp.toFixed(2))}=$1{isDiscount ? " 折价" : ""}
          </span>
        ) : (
          <span className="text-slate-400">充值未公开</span>
        )}
        {isUltraLow ? (
          <span
            className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            title="显著低于官网常规价，可能为逆向/池化或特惠分组，建议先小额或带 Key 核对"
          >
            超低价·核对分组
          </span>
        ) : row.hasCaveatGroups ? (
          <span
            className="rounded bg-amber-50 px-1.5 py-0.5 text-[11px] font-medium text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
            title="含低价特惠或逆向分组，下单前请核对分组名称"
          >
            含特惠组
          </span>
        ) : null}
      </div>
    </div>
  );
}

function EasyRatingCell({ row, onInspect }: { row: LeaderboardRow; onInspect: (r: LeaderboardRow) => void }) {
  const er = row.easyRating;
  const pillCls =
    er.tone === "ok"
      ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
      : er.tone === "bad"
        ? "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
        : er.tone === "warn"
          ? "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
          : "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300";
  return (
    <button
      type="button"
      onClick={() => onInspect(row)}
      title={`${er.hint}（点击看 7 项打分依据）`}
      className="group flex flex-col items-start gap-1.5 rounded-lg px-2 py-1 text-left transition-colors hover:bg-slate-100/80 dark:hover:bg-slate-800/70"
    >
      <div className="flex items-center gap-1 tnum">
        <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
        <span className="text-[15px] font-semibold text-slate-900 dark:text-white">{er.stars.toFixed(1)}</span>
        <Info className="h-3.5 w-3.5 text-slate-300 transition-colors group-hover:text-blue-500" />
      </div>
      <span className={`inline-block rounded-md px-2 py-0.5 text-[11.5px] font-medium ${pillCls}`}>
        {er.label}
      </span>
    </button>
  );
}

function StabilityCell({ row }: { row: LeaderboardRow }) {
  const isProbed = row.verifLevel === "L2+" || row.verifLevel === "L4+";
  const hasOutage = row.uptime30d != null && row.uptime30d < 95;
  const isSlow = (row.medianMs != null && row.medianMs > 3000) || (row.verifTtftMs != null && row.verifTtftMs > 3000);

  if (hasOutage || isSlow) {
    const slowMs = row.verifTtftMs && row.verifTtftMs > 3000 ? row.verifTtftMs : row.medianMs;
    return (
      <div className="tnum">
        <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-amber-700 dark:text-amber-400">
          <AlertTriangle className="h-4 w-4 shrink-0" />
          <span>{hasOutage ? `近期掉线 ${Math.round(row.uptime30d!)}%` : `响应偏慢 ${fmtSecZh(slowMs)}`}</span>
        </div>
        <div className="mt-1 text-[12px] text-slate-500">
          {isProbed ? "已核验真伪 · 但偏慢" : "建议先小额或带 Key 试测"}
        </div>
      </div>
    );
  }
  if (isProbed) {
    return (
      <div className="tnum">
        <div className="inline-flex items-center gap-1.5 text-[13px] font-semibold text-emerald-700 dark:text-emerald-400">
          <ShieldCheck className="h-4 w-4 shrink-0" />
          <span>{row.verifTtftMs ? `首字 ${fmtSecZh(row.verifTtftMs)}` : "已核验真伪"}</span>
        </div>
        <div className="mt-1 text-[12px] text-slate-500">
          {row.verifTps ? `${row.verifTps} 字/秒` : row.medianMs ? `响应 ${fmtSecZh(row.medianMs)}` : "真实对话核验"}
          {row.uptime30d != null ? ` · 30天 ${Math.round(row.uptime30d)}%` : ""}
        </div>
      </div>
    );
  }
  return (
    <div className="tnum">
      <div className="flex items-center gap-1.5 text-[13px] font-semibold text-slate-800 dark:text-slate-200">
        <span className="h-2 w-2 rounded-full bg-emerald-500" />
        <span>{row.uptime30d != null ? `30天 ${Math.round(row.uptime30d)}%` : "巡检正常"}</span>
      </div>
      <div className="mt-1 text-[12px] text-slate-500">
        {row.medianMs ? `中位 ${fmtSecZh(row.medianMs)}` : "接口正常"} · 未实测对话
      </div>
    </div>
  );
}

function CacheRateCell({ row }: { row: LeaderboardRow }) {
  if (row.verifCacheRate != null) {
    const pct = Math.min(100, Math.max(0, Math.round(row.verifCacheRate * 100)));
    return (
      <div className="w-[108px] tnum" title="真实发对话实测测得的 Prompt 缓存命中率">
        <div className="flex items-center justify-between text-[13px] font-semibold text-emerald-700 dark:text-emerald-400">
          <span>真缓存</span>
          <span>{pct}%</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-emerald-100 dark:bg-emerald-950">
          <div className="h-full rounded-full bg-emerald-500" style={{ width: `${pct}%` }} />
        </div>
        <div className="mt-1 text-[11.5px] text-emerald-600/80 dark:text-emerald-400/80">对话实测命中</div>
      </div>
    );
  }
  const cov = row.cacheCoverage;
  if (cov != null && cov > 0) {
    const pct = Math.min(100, Math.max(0, Math.round(cov)));
    return (
      <div className="w-[108px] tnum" title={`该站公开价目中 ${pct}% 的常规模型标明了 Prompt 缓存读取折扣价（非对话实测命中率）`}>
        <div className="flex items-center justify-between text-[13px] font-medium text-slate-700 dark:text-slate-200">
          <span>支持缓存</span>
          <span>{pct}%</span>
        </div>
        <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
          <div
            className={`h-full rounded-full ${pct >= 80 ? "bg-blue-500" : "bg-slate-400"}`}
            style={{ width: `${pct}%` }}
          />
        </div>
        <div className="mt-1 text-[11.5px] text-slate-400">公开缓存计费</div>
      </div>
    );
  }
  return (
    <div className="text-[12.5px] text-slate-400" title="该站公开价目未标明缓存读取计费">
      <div>未公开</div>
      <div className="mt-1 text-[11.5px] text-slate-300 dark:text-slate-600">未标缓存价</div>
    </div>
  );
}

function ScaleRankCell({ row }: { row: LeaderboardRow }) {
  const rank = row.trafficRank;
  if (rank != null && rank > 0) {
    const isHot = rank <= 100_000;
    return (
      <div
        className="tnum"
        title={`全球独立访问热度排名 #${rank.toLocaleString()}（Tranco / Google CrUX Chrome / Cisco Umbrella / Majestic 四源联合）；中转站普遍不公开真实总 Token 量，以此客观反映站点规模`}
      >
        <div
          className={`inline-flex items-center gap-1 text-[13.5px] font-semibold ${
            isHot ? "text-indigo-600 dark:text-indigo-400" : "text-slate-800 dark:text-slate-200"
          }`}
        >
          {isHot && <Flame className="h-3.5 w-3.5 text-orange-500" />}
          <span>{fmtRank(rank)}</span>
        </div>
        <div className="mt-1 text-[11.5px] text-slate-400">全球热度榜</div>
      </div>
    );
  }
  return (
    <div className="text-[12.5px] text-slate-400" title="未进入全球百万流量榜，多为垂直小众或新站">
      <div>小众站</div>
      <div className="mt-1 text-[11.5px] text-slate-300 dark:text-slate-600">未进百万榜</div>
    </div>
  );
}

export function LeaderboardPage() {
  const { compare, workspaceTabs } = useAppStore();
  const [sort, setSort] = useState("recommend");
  const [pmode, setPmode] = useState<"month" | "token">("month");
  const [onlyVerified, setOnlyVerified] = useState(false);
  const [onlyClean, setOnlyClean] = useState(false);
  const [onlyFree, setOnlyFree] = useState(false);
  const [onlyClaudeCode, setOnlyClaudeCode] = useState(false);
  const [onlyCache, setOnlyCache] = useState(false);
  const [q, setQ] = useState("");
  const [page, setPage] = useState(1);

  const [reviewTarget, setReviewTarget] = useState<{ domain: string; name: string } | null>(null);
  const [inspectRow, setInspectRow] = useState<LeaderboardRow | null>(null);
  const [localReviewDelta, setLocalReviewDelta] = useState<Record<string, { countAdd: number; sumAdd: number }>>({});

  const { data, isLoading, isFetching } = useQuery({
    queryKey: ["leaderboard", sort, onlyVerified, onlyClean, onlyFree, onlyClaudeCode, onlyCache, q.trim(), page],
    queryFn: () =>
      fetchLeaderboard({
        sort,
        onlyVerified,
        onlyClean,
        onlyFree,
        onlyClaudeCode,
        onlyCache,
        q: q.trim(),
        page,
      }),
    placeholderData: keepPreviousData,
    staleTime: 60_000,
  });

  const reset = () => setPage(1);

  const quickTargetSites =
    compare.length >= 2
      ? compare.slice(0, 4).map((d) => {
          const hit = data?.rows.find((r) => r.domain === d);
          return { domain: d, name: hit?.name || d };
        })
      : (data?.rows ?? []).slice(0, 4).map((r) => ({ domain: r.domain, name: r.name }));

  const quickLabelPrefix = compare.length >= 2 ? `已选 ${quickTargetSites.length} 站` : `当前榜前 ${quickTargetSites.length} 站`;

  return (
    <div className="space-y-6">
      <div className="flex flex-wrap items-end justify-between gap-4">
        <div>
          <h1 className="text-[24px] font-semibold leading-[1.35] text-slate-900 sm:text-[26px] dark:text-white">
            AI 中转站综合比价榜
          </h1>
          <p className="mt-2 flex flex-wrap items-center gap-x-2.5 gap-y-1 text-[13.5px] text-slate-500 dark:text-slate-400">
            <span className="inline-flex items-center gap-1.5 font-medium text-emerald-700 dark:text-emerald-400">
              <span className="h-2 w-2 rounded-full bg-emerald-500" />
              {data?.updatedAt ? `最近巡检 ${formatRelativeTime(data.updatedAt)}` : "30 天连续心跳监测"}
            </span>
            <span className="text-slate-300">·</span>
            <span>占位/异常价已自动隔离</span>
            <span className="text-slate-300">·</span>
            <span>默认优先展示 30 天稳态与高信誉站点</span>
          </p>
        </div>
        {data && (
          <div className="flex flex-wrap items-center gap-2 text-[12.5px] tnum">
            {data.summary?.totalIndexed != null && data.summary.totalIndexed > data.summary.totalStations && (
              <span className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
                全网收录 <b className="font-semibold text-slate-900 dark:text-white">{data.summary.totalIndexed.toLocaleString()}</b> 站
              </span>
            )}
            <span className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              公开比价 <b className="font-semibold text-slate-900 dark:text-white">{(data.summary?.totalStations ?? 0).toLocaleString()}</b>
            </span>
            <span className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300">
              30天稳态 <b className="font-semibold text-emerald-700 dark:text-emerald-400">{(data.summary?.stableCount ?? 0).toLocaleString()}</b>
            </span>
            <span
              className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
              title="Tranco 7M + Google CrUX Chrome(全球/CN/HK/SG) + Cisco Umbrella + Majestic + BuiltWith + NetAPI 多源联合"
            >
              全球热度 <b className="font-semibold text-indigo-600 dark:text-indigo-400">{(data.summary?.rankedScaleCount ?? 0).toLocaleString()}</b>
            </span>
            <span
              className="rounded-lg border border-slate-200/80 bg-white px-3 py-1.5 text-slate-600 dark:border-slate-800 dark:bg-slate-900 dark:text-slate-300"
              title="10 大独立拨测源联合核验"
            >
              多源实测 <b className="font-semibold text-blue-600 dark:text-blue-400">{(data.summary?.verifiedCount ?? 0).toLocaleString()}</b>
            </span>
          </div>
        )}
      </div>

      <div className="rounded-2xl border border-slate-200/80 bg-white shadow-[0_1px_3px_rgba(15,23,42,0.03)] dark:border-slate-800 dark:bg-slate-900">
        {/* Buyer Sort & Filter Toolbar */}
        <div className="space-y-3 border-b border-slate-100 bg-slate-50/40 px-5 py-3.5 dark:border-slate-800 dark:bg-slate-950/40">
          <div className="flex flex-wrap items-center justify-between gap-3">
            <div className="inline-flex flex-wrap rounded-lg bg-slate-100/90 p-0.5 text-[13px] dark:bg-slate-800/80">
              {(
                [
                  ["recommend", "综合推荐"],
                  ["scale", "热度规模"],
                  ["claude", "Claude 低价"],
                  ["gpt", "GPT 低价"],
                  ["deepseek", "DeepSeek 低价"],
                  ["cache", "缓存率高"],
                  ["models", "模型最全"],
                  ["verified", "已实测"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => {
                    setSort(k);
                    reset();
                  }}
                  className={`rounded-md px-3 py-1.5 font-medium transition-all ${
                    sort === k
                      ? "bg-white text-blue-600 shadow-xs dark:bg-slate-700 dark:text-blue-300"
                      : "text-slate-500 hover:text-slate-900 dark:text-slate-400 dark:hover:text-white"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>

            <div className="inline-flex rounded-lg bg-slate-100/90 p-0.5 text-[13px] dark:bg-slate-800/80">
              <button
                type="button"
                onClick={() => setPmode("month")}
                className={`rounded-md px-3 py-1.5 font-medium transition-all ${
                  pmode === "month"
                    ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                按月估算
              </button>
              <button
                type="button"
                onClick={() => setPmode("token")}
                className={`rounded-md px-3 py-1.5 font-medium transition-all ${
                  pmode === "token"
                    ? "bg-white text-slate-900 shadow-xs dark:bg-slate-700 dark:text-white"
                    : "text-slate-500 hover:text-slate-800 dark:text-slate-400"
                }`}
              >
                百万字单价
              </button>
            </div>
          </div>

          <div className="flex flex-wrap items-center justify-between gap-3 text-[13px]">
            <div className="flex flex-wrap items-center gap-2">
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={onlyCache}
                  onChange={(e) => {
                    setOnlyCache(e.target.checked);
                    reset();
                  }}
                  className="accent-blue-600"
                />
                支持缓存
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={onlyClaudeCode}
                  onChange={(e) => {
                    setOnlyClaudeCode(e.target.checked);
                    reset();
                  }}
                  className="accent-blue-600"
                />
                Claude Code
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={onlyClean}
                  onChange={(e) => {
                    setOnlyClean(e.target.checked);
                    reset();
                  }}
                  className="accent-blue-600"
                />
                纯常规
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={onlyFree}
                  onChange={(e) => {
                    setOnlyFree(e.target.checked);
                    reset();
                  }}
                  className="accent-blue-600"
                />
                免费试
              </label>
              <label className="inline-flex cursor-pointer items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200">
                <input
                  type="checkbox"
                  checked={onlyVerified}
                  onChange={(e) => {
                    setOnlyVerified(e.target.checked);
                    reset();
                  }}
                  className="accent-blue-600"
                />
                已实测
              </label>
            </div>

            <div className="flex flex-wrap items-center gap-2">
              <div className="relative">
                <Search className="pointer-events-none absolute left-3 top-1/2 h-4 w-4 -translate-y-1/2 text-slate-400" />
                <input
                  type="text"
                  value={q}
                  onChange={(e) => {
                    setQ(e.target.value);
                    reset();
                  }}
                  placeholder="搜站名 / 域名…"
                  className="w-44 rounded-lg border border-slate-200/90 bg-white py-1.5 pl-9 pr-3 text-[13px] focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-900"
                />
              </div>

              {quickTargetSites.length > 0 && (
                <>
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openMultiWorkspace(
                        quickTargetSites,
                        quickTargetSites.length >= 3 ? "grid4" : quickTargetSites.length === 2 ? "split2" : "single",
                      )
                    }
                    title={`一键 4 窗同屏打开${quickLabelPrefix}注册与测 Key`}
                    className="inline-flex items-center gap-1.5 rounded-lg bg-blue-600 px-3 py-1.5 font-medium text-white transition-colors hover:bg-blue-700"
                  >
                    <Grid2x2 className="h-3.5 w-3.5" />
                    {compare.length >= 2 ? `同屏开测 (${quickTargetSites.length})` : "4窗同屏开测"}
                  </button>
                  <button
                    type="button"
                    onClick={() =>
                      appStore.openRealShowcase({
                        sites: quickTargetSites,
                        style: "frame",
                        caption:
                          compare.length >= 2
                            ? `实机对比 ${quickTargetSites.length} 家 AI 中转站`
                            : "RelayPrice 实时榜单 · 实机比价展示",
                      })
                    }
                    title={`一键截取当前真实画面并加 RelayPrice Logo 水印（也支持多窗真图拼图）`}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200/90 bg-white px-3 py-1.5 font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                  >
                    <Camera className="h-3.5 w-3.5 text-blue-600" /> 实机截图
                  </button>
                </>
              )}
            </div>
          </div>
        </div>

        {/* Complete 7-Signal Buyer Table */}
        <div className="overflow-x-auto">
          <table className="w-full border-collapse text-left">
            <thead>
              <tr className="border-b border-slate-200/80 bg-slate-50/40 text-[12.5px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/30 dark:text-slate-400">
                <th className="py-3.5 pl-5 pr-3">站点 · 模型数 · 评论</th>
                <th className="px-3 py-3.5 whitespace-nowrap">小白评分</th>
                <th className="px-3 py-3.5 whitespace-nowrap">
                  旗舰实付价
                  <span className="ml-1 font-normal text-slate-400">
                    ({pmode === "month" ? "月估" : "入/出"})
                  </span>
                </th>
                <th className="px-3 py-3.5 whitespace-nowrap">稳定性</th>
                <th
                  className="cursor-pointer px-3 py-3.5 whitespace-nowrap hover:text-blue-600"
                  onClick={() => {
                    setSort("cache");
                    reset();
                  }}
                >
                  缓存率 {sort === "cache" ? "▼" : ""}
                </th>
                <th
                  className="cursor-pointer px-3 py-3.5 whitespace-nowrap hover:text-blue-600"
                  title="基于 Tranco / Umbrella 全球访问热度排名（中转站不公开真实总 Token 量，以此客观衡量站点规模）"
                  onClick={() => {
                    setSort("scale");
                    reset();
                  }}
                >
                  <span className="inline-flex items-center gap-1">
                    热度规模 {sort === "scale" ? "▲" : ""}
                    <Info className="h-3.5 w-3.5 text-slate-400" />
                  </span>
                </th>
                <th className="py-3.5 pl-3 pr-5 text-right whitespace-nowrap">操作</th>
              </tr>
            </thead>
            <tbody className={`divide-y divide-slate-100 dark:divide-slate-800/80 ${isFetching ? "opacity-75" : ""}`}>
              {isLoading && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    正在加载全网 7 维主力比价排行…
                  </td>
                </tr>
              )}
              {!isLoading && data?.rows.length === 0 && (
                <tr>
                  <td colSpan={7} className="py-12 text-center text-sm text-slate-400">
                    当前筛选条件下暂无匹配站点，试试放宽筛选条件
                  </td>
                </tr>
              )}
              {data?.rows.map((row) => {
                const isCmp = compare.includes(row.domain);
                const delta = localReviewDelta[row.domain];
                const rvCnt = row.reviewCount + (delta?.countAdd ?? 0);
                const rvAvg =
                  rvCnt > 0
                    ? Math.round(
                        (((row.reviewAvg ?? 0) * row.reviewCount + (delta?.sumAdd ?? 0)) / rvCnt) * 10,
                      ) / 10
                    : null;
                return (
                  <tr key={row.domain} className="transition-colors hover:bg-slate-50/75 dark:hover:bg-slate-800/35">
                    {/* Col 1: Station + Model Count + Inline Reviews */}
                    <td className="py-4 pl-5 pr-3 max-w-[270px]">
                      <div className="flex items-start gap-3 min-w-0">
                        <span className="mt-0.5 flex h-9 w-9 shrink-0 items-center justify-center rounded-xl bg-blue-50 text-[13px] font-semibold text-blue-700 ring-1 ring-blue-100 dark:bg-blue-950/60 dark:text-blue-300 dark:ring-blue-900">
                          {stationMonogram(row.name, row.domain)}
                        </span>
                        <div className="min-w-0 flex-1">
                          <div className="flex items-center gap-1.5 flex-wrap">
                            <Link
                              href={`/site/${encodeURIComponent(row.domain)}`}
                              className="truncate text-[15px] font-semibold leading-snug text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                            >
                              {row.name}
                            </Link>
                            {row.hasAnthropic && (
                              <span className="rounded bg-indigo-50 px-1.5 py-0.5 text-[11px] font-medium text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300">
                                CC
                              </span>
                            )}
                            {row.hasFree && (
                              <span className="rounded bg-emerald-50 px-1.5 py-0.5 text-[11px] font-medium text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                                免费试
                              </span>
                            )}
                          </div>
                          <div className="mt-1 flex flex-wrap items-center gap-x-1.5 gap-y-0.5 text-[12px] text-slate-500">
                            <span className="font-mono truncate max-w-[125px]">{row.domain}</span>
                            <span className="text-slate-300">·</span>
                            <span className="shrink-0 text-slate-600 dark:text-slate-300 tnum">
                              {row.modelCount} 款
                            </span>
                            <span className="text-slate-300">·</span>
                            <button
                              type="button"
                              onClick={() => setReviewTarget({ domain: row.domain, name: row.name })}
                              className={`inline-flex items-center gap-1 transition-colors ${
                                rvCnt > 0
                                  ? "font-medium text-amber-600 hover:text-amber-700 dark:text-amber-400"
                                  : "text-slate-400 hover:text-blue-600"
                              }`}
                            >
                              <MessageSquare className="h-3 w-3" />
                              {rvCnt > 0 && rvAvg != null ? `★${rvAvg.toFixed(1)} (${rvCnt})` : "评价"}
                            </button>
                          </div>
                        </div>
                      </div>
                    </td>

                    {/* Col 2: Beginner-Friendly Easy Rating */}
                    <td className="px-3 py-4 whitespace-nowrap">
                      <EasyRatingCell row={row} onInspect={setInspectRow} />
                    </td>

                    {/* Col 3: Flagship CNY Price Stack */}
                    <td className="px-3 py-4 min-w-[205px] max-w-[245px]">
                      <FlagshipPriceStack row={row} mode={pmode} />
                    </td>

                    {/* Col 4: Stability */}
                    <td className="px-3 py-4 whitespace-nowrap">
                      <StabilityCell row={row} />
                    </td>

                    {/* Col 5: Cache Rate */}
                    <td className="px-3 py-4 whitespace-nowrap">
                      <CacheRateCell row={row} />
                    </td>

                    {/* Col 6: Scale / Global Traffic Rank */}
                    <td className="px-3 py-4 whitespace-nowrap">
                      <ScaleRankCell row={row} />
                    </td>

                    {/* Col 7: Direct Actions */}
                    <td className="py-4 pl-3 pr-5 text-right whitespace-nowrap">
                      <div className="inline-flex items-center gap-1.5">
                        <button
                          type="button"
                          onClick={() => appStore.openMiniBrowser(row.domain, row.name)}
                          className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                            workspaceTabs.some((t) => t.domain === row.domain)
                              ? "bg-emerald-50 text-emerald-700 ring-1 ring-emerald-200 hover:bg-emerald-100 dark:bg-emerald-950/60 dark:text-emerald-300"
                              : "bg-blue-50 text-blue-700 hover:bg-blue-100 dark:bg-blue-950/70 dark:text-blue-300"
                          }`}
                        >
                          <ExternalLink className="h-3.5 w-3.5" />{" "}
                          {workspaceTabs.some((t) => t.domain === row.domain) ? "观察中" : "开窗"}
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.openKeyTester(row.domain, row.name)}
                          className="rounded-lg border border-slate-200/90 bg-white px-2.5 py-1.5 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-slate-300 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                        >
                          测Key
                        </button>
                        <button
                          type="button"
                          onClick={() => appStore.toggleCompare(row.domain)}
                          className={`rounded-lg border px-2 py-1.5 text-[12.5px] font-medium transition-colors ${
                            isCmp
                              ? "border-blue-600 bg-blue-600 text-white"
                              : "border-slate-200/90 bg-white text-slate-500 hover:border-slate-300 hover:text-slate-800 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                          }`}
                        >
                          {isCmp ? <Check className="h-3.5 w-3.5" /> : "+对比"}
                        </button>
                      </div>
                    </td>
                  </tr>
                );
              })}
            </tbody>
          </table>
        </div>

        {/* Pagination */}
        {data && (
          <div className="flex flex-wrap items-center justify-between gap-2 border-t border-slate-100 px-4 py-3 text-xs text-slate-500 dark:border-slate-800">
            <span className="tnum">
              第 {data.pagination.page} / {data.pagination.totalPages} 页 · 共 {data.pagination.total.toLocaleString()}{" "}
              家站点
            </span>
            <div className="flex items-center gap-1.5">
              <button
                type="button"
                disabled={page <= 1}
                onClick={() => setPage((p) => Math.max(1, p - 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                <ChevronLeft className="h-3.5 w-3.5" /> 上一页
              </button>
              <button
                type="button"
                disabled={page >= data.pagination.totalPages}
                onClick={() => setPage((p) => Math.min(data.pagination.totalPages, p + 1))}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 font-semibold disabled:opacity-40 dark:border-slate-700"
              >
                下一页 <ChevronRight className="h-3.5 w-3.5" />
              </button>
            </div>
          </div>
        )}
      </div>

      {/* Transparent Honesty Footnote */}
      <p className="px-1 text-[11.5px] leading-relaxed text-slate-400">
        数据口径说明：① 中转站普遍不公开平台总 Token 消耗量，本站拒绝虚构或估算假 Token
        数字，「热度规模」采用 Tranco / Umbrella 独立全球访问排名客观反映站点体量；②「缓存率」严格区分真实对话测得的「真缓存命中率」与公开价目「支持缓存计费覆盖率」。
      </p>

      {/* Slide-over Real Reviews Drawer */}
      {reviewTarget && (
        <ReviewDrawer
          domain={reviewTarget.domain}
          name={reviewTarget.name}
          onClose={() => setReviewTarget(null)}
          onSubmitted={(r) =>
            setLocalReviewDelta((prev) => {
              const cur = prev[reviewTarget.domain] ?? { countAdd: 0, sumAdd: 0 };
              return { ...prev, [reviewTarget.domain]: { countAdd: cur.countAdd + 1, sumAdd: cur.sumAdd + r } };
            })
          }
        />
      )}

      {/* Compact 7-Dim Beginner Score Breakdown Modal */}
      {inspectRow && (
        <div
          className="fixed inset-0 z-50 flex items-center justify-center bg-slate-950/45 p-4 backdrop-blur-[1px]"
          onClick={() => setInspectRow(null)}
        >
          <div
            role="dialog"
            aria-modal="true"
            onClick={(e) => e.stopPropagation()}
            className="w-full max-w-md rounded-2xl border border-slate-200 bg-white p-5 shadow-2xl dark:border-slate-800 dark:bg-slate-900"
          >
            <div className="flex items-start justify-between gap-3">
              <div>
                <div className="flex items-center gap-2">
                  <span className="inline-flex items-center gap-1 text-lg font-extrabold text-amber-600 tnum">
                    <Star className="h-4 w-4 fill-amber-400 text-amber-500" />
                    {inspectRow.easyRating.stars.toFixed(1)}
                  </span>
                  <span className="rounded-md bg-blue-50 px-2 py-0.5 text-xs font-bold text-blue-700 dark:bg-blue-950/60 dark:text-blue-300">
                    {inspectRow.easyRating.label}
                  </span>
                </div>
                <h3 className="mt-1 text-sm font-bold text-slate-900 dark:text-white">
                  {inspectRow.name}（{inspectRow.domain}）
                </h3>
                <p className="mt-1 text-xs leading-relaxed text-slate-500">{inspectRow.easyRating.hint}</p>
              </div>
              <button
                type="button"
                onClick={() => setInspectRow(null)}
                className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 dark:hover:bg-slate-800"
              >
                <X className="h-4 w-4" />
              </button>
            </div>

            <div className="mt-4 space-y-2 border-t border-slate-100 pt-3.5 dark:border-slate-800">
              <div className="flex items-center justify-between text-[11px] font-semibold text-slate-500">
                <span>7 项公开信号明细</span>
                <span className="tnum">综合参考分 {inspectRow.score.toFixed(1)} / 100（未实测封顶 74）</span>
              </div>
              {DIM_LABELS.map((lbl, idx) => {
                const v = Math.min(100, Math.max(0, Math.round(inspectRow.dims[idx] ?? 50)));
                return (
                  <div key={lbl} className="grid grid-cols-[72px_1fr_32px] items-center gap-2 text-xs">
                    <span className="text-slate-600 dark:text-slate-300">{lbl}</span>
                    <div className="h-2 overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full ${v >= 80 ? "bg-blue-500" : v >= 60 ? "bg-amber-400" : "bg-rose-400"}`}
                        style={{ width: `${v}%` }}
                      />
                    </div>
                    <span className="text-right font-bold text-slate-700 dark:text-slate-200 tnum">{v}</span>
                  </div>
                );
              })}
            </div>

            <div className="mt-4 flex items-center justify-end gap-2 border-t border-slate-100 pt-3 dark:border-slate-800">
              <button
                type="button"
                onClick={() => {
                  const t = inspectRow;
                  setInspectRow(null);
                  appStore.openKeyTester(t.domain, t.name);
                }}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-bold text-white hover:bg-slate-800 dark:bg-slate-100 dark:text-slate-900"
              >
                带 Key 现场实测
              </button>
              <Link
                href={`/site/${encodeURIComponent(inspectRow.domain)}`}
                onClick={() => setInspectRow(null)}
                className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-blue-700"
              >
                查看完整档案 →
              </Link>
            </div>
          </div>
        </div>
      )}
    </div>
  );
}
