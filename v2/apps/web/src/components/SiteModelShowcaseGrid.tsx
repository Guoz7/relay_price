import { Link } from "wouter";
import { Check, Copy, FlaskConical, KeyRound, ShieldAlert, Wrench } from "lucide-react";
import {
  fmtMoney,
  fmtSecZh,
  resolveModelBrand,
  standardizeGatewayGroup,
  standardizeModelName,
  type SiteDetailResponse,
} from "@relay/shared";
import type { SiteQuotesResponse } from "../lib/api";
import type { Evidence, SiteVerifItem } from "./SiteCommunityTelemetryCard";

type FlagshipQuote = SiteDetailResponse["flagshipQuotes"][number];
type TableQuoteRow = SiteQuotesResponse["rows"][number];

export interface NormalizedShowcaseItem {
  key: string;
  modelSlug: string;
  canonical: string;
  rawModelName: string | null;
  groupName: string;
  lane: string;
  kind: "token" | "call";
  inputCny: number | null;
  outputCny: number | null;
  cacheCny: number | null;
  callCny: number | null;
  monthlyCny: number | null;
  savingsPct: number | null;
  protocols: string[];
}

export interface SiteModelShowcaseGridProps {
  flagshipQuotes: readonly FlagshipQuote[];
  groupQuoteRows?: readonly TableQuoteRow[];
  quotesLoading?: boolean;
  station: SiteDetailResponse["station"];
  passport?: SiteDetailResponse["passport"];
  selectedGroupName: string | null;
  urlModelParam: string;
  copiedIdx: string | null;
  observations?: Evidence | null;
  verifList: readonly SiteVerifItem[];
  onCopyId: (copyKey: string, modelIdText: string) => void;
  buildSetupHref: (modelSlug?: string, rawModel?: string | null) => string;
  buildPlaygroundHref: (modelSlug?: string, rawModel?: string | null) => string;
  onInspectRow: (item: NormalizedShowcaseItem) => void;
}

const PASSING_VERDICTS = new Set(["authentic", "verified_live", "pass"]);
const FAILING_VERDICTS = new Set(["fake", "downgraded", "suspect", "fail"]);

export function SiteModelShowcaseGrid({
  flagshipQuotes,
  groupQuoteRows = [],
  quotesLoading = false,
  station,
  passport,
  selectedGroupName,
  urlModelParam,
  copiedIdx,
  observations,
  verifList,
  onCopyId,
  buildSetupHref,
  buildPlaygroundHref,
  onInspectRow,
}: SiteModelShowcaseGridProps) {
  // When a non-default group is active, ONLY use actual group-filtered rows from quotesQ (no fabricated ratio multiplication)
  const items: NormalizedShowcaseItem[] = (() => {
    const pickRows = selectedGroupName
      ? groupQuoteRows
      : groupQuoteRows.length > 0 && urlModelParam
        ? (() => {
            const matchedRow = groupQuoteRows.find(
              (r) =>
                r.model_slug.toLowerCase() === urlModelParam.toLowerCase() ||
                r.canonical.toLowerCase() === urlModelParam.toLowerCase(),
            );
            return matchedRow ? [matchedRow, ...groupQuoteRows.filter((r) => r !== matchedRow)] : groupQuoteRows;
          })()
        : [];

    if (selectedGroupName) {
      return pickRows.slice(0, 3).map((r) => ({
        key: `${r.model_slug}:${r.lane}:${r.group_name}`,
        modelSlug: r.model_slug,
        canonical: r.canonical,
        rawModelName: r.raw_model_name || r.rawModelName || null,
        groupName: r.group_name || selectedGroupName,
        lane: r.lane,
        kind: r.kind === "call" ? "call" : "token",
        inputCny: r.input_cny,
        outputCny: r.output_cny,
        cacheCny: r.cache_cny,
        callCny: r.call_cny,
        monthlyCny: r.monthly_cny,
        savingsPct: null,
        protocols: r.protocols || [],
      }));
    }

    // Default showcase: anchor on flagshipQuotes (merged with real groupQuoteRows when matching canonical/slug)
    const fromFlagship = flagshipQuotes.slice(0, 3).map((q) => {
      const liveRow = groupQuoteRows.find(
        (r) =>
          (r.model_slug.toLowerCase() === q.modelSlug.toLowerCase() ||
            r.canonical.toLowerCase() === q.canonical.toLowerCase()) &&
          (r.group_name.toLowerCase() === "default" || !r.group_name),
      );
      const qRawName =
        "rawModelName" in q && typeof (q as Record<string, unknown>).rawModelName === "string"
          ? String((q as Record<string, unknown>).rawModelName)
          : null;
      return {
        key: `${q.modelSlug}:default`,
        modelSlug: q.modelSlug,
        canonical: q.canonical,
        rawModelName: liveRow?.raw_model_name || liveRow?.rawModelName || qRawName,
        groupName: liveRow?.group_name || "default",
        lane: liveRow?.lane || "standard",
        kind: liveRow?.kind === "call" ? "call" : "token",
        inputCny: liveRow?.input_cny ?? q.inputCny ?? null,
        outputCny: liveRow?.output_cny ?? q.outputCny ?? null,
        cacheCny: liveRow?.cache_cny ?? null,
        callCny: liveRow?.call_cny ?? null,
        monthlyCny: liveRow?.monthly_cny ?? q.monthlyCny ?? null,
        savingsPct: q.savingsPct ?? null,
        protocols: liveRow?.protocols ?? [],
      } satisfies NormalizedShowcaseItem;
    });

    if (urlModelParam) {
      const urlInFlagship = fromFlagship.some(
        (it) =>
          it.modelSlug.toLowerCase() === urlModelParam.toLowerCase() ||
          it.canonical.toLowerCase() === urlModelParam.toLowerCase(),
      );
      const urlLive = pickRows[0];
      if (!urlInFlagship && urlLive && (urlLive.model_slug.toLowerCase() === urlModelParam.toLowerCase() || urlLive.canonical.toLowerCase() === urlModelParam.toLowerCase())) {
        return [
          {
            key: `${urlLive.model_slug}:${urlLive.lane}:${urlLive.group_name}`,
            modelSlug: urlLive.model_slug,
            canonical: urlLive.canonical,
            rawModelName: urlLive.raw_model_name || urlLive.rawModelName || null,
            groupName: urlLive.group_name || "default",
            lane: urlLive.lane,
            kind: urlLive.kind === "call" ? "call" : "token",
            inputCny: urlLive.input_cny,
            outputCny: urlLive.output_cny,
            cacheCny: urlLive.cache_cny,
            callCny: urlLive.call_cny,
            monthlyCny: urlLive.monthly_cny,
            savingsPct: null,
            protocols: urlLive.protocols || [],
          },
          ...fromFlagship.slice(0, 2),
        ];
      }
    }
    return fromFlagship;
  })();

  if (selectedGroupName && quotesLoading && items.length === 0) {
    return (
      <div className="border-b border-slate-100 pb-3 text-xs text-slate-400 dark:border-slate-800">
        正在加载「{selectedGroupName}」分组真实报价…
      </div>
    );
  }

  if (items.length === 0) {
    return selectedGroupName ? (
      <div className="border-b border-slate-100 pb-3 text-xs text-slate-500 dark:border-slate-800">
        分组「{selectedGroupName}」当前筛选下暂无已收录模型报价（下方明细表同步）。
      </div>
    ) : null;
  }

  const perfList = observations?.publicTelemetry?.perfByModel ?? [];
  const spots = observations?.spots ?? [];

  return (
    <div className="space-y-2 border-b border-slate-100 pb-3.5 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex flex-wrap items-center gap-2">
          <h3 className="font-semibold text-slate-900 dark:text-white">
            主力模型速览（{items.length} 款）
          </h3>
          <span className="text-[11px] text-slate-400">
            {selectedGroupName ? `已切换真实分组「${selectedGroupName}」` : "全站与单模型指标分列 · 报价每百万 Token 计"}
          </span>
        </div>
        <button
          type="button"
          onClick={() => {
            const el = document.getElementById("site-all-quotes-table");
            if (el) el.scrollIntoView({ behavior: "smooth", block: "start" });
          }}
          className="text-[11.5px] font-semibold text-blue-600 hover:underline dark:text-blue-400"
        >
          查看全部 {station.modelCount} 款 ↓
        </button>
      </div>

      <div className="grid grid-cols-1 gap-2.5 md:grid-cols-3 tnum">
        {items.map((item) => {
          const s1 = item.modelSlug.toLowerCase();
          const s2 = item.canonical.toLowerCase();
          const isSelectedTarget =
            Boolean(urlModelParam) &&
            (s1 === urlModelParam.toLowerCase() || s2 === urlModelParam.toLowerCase());

          const brand = resolveModelBrand(item.modelSlug);
          const brandTone =
            brand.tone === "orange"
              ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
              : brand.tone === "emerald"
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                : brand.tone === "violet"
                  ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
                  : "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300";

          const copyModelId = item.rawModelName || item.canonical;
          const isAliasDiff =
            Boolean(item.rawModelName) && item.rawModelName!.toLowerCase() !== item.canonical.toLowerCase();
          const copyKey = `card:${item.key}`;
          const displayName = standardizeModelName(item.modelSlug, item.canonical);

          const groupMeta = station.groups.find(
            (g) => g.name.trim().toLowerCase() === item.groupName.trim().toLowerCase(),
          );
          const groupStd = standardizeGatewayGroup(item.groupName, groupMeta?.desc, groupMeta?.caveats);
          const isRateUnknown =
            passport?.rateGrade === "L-D" && (item.kind === "call" ? item.callCny !== 0 : item.monthlyCny !== 0);

          const perf = perfList.find((m) => {
            const mk = m.model.trim().toLowerCase();
            return mk === s1 || mk === s2;
          });

          // Strict verification attribution (never mark fail/fake/downgraded/http-only as verified!)
          const matchingSpots = spots.filter((s) => {
            const mk = (s.model_slug || "").trim().toLowerCase();
            return mk === s1 || mk === s2;
          });
          const sameGroupSpot =
            matchingSpots.find(
              (s) => (s.group_name || "default").trim().toLowerCase() === item.groupName.trim().toLowerCase(),
            ) ?? matchingSpots[0];
          const probe = verifList.find((v) => {
            const mk = (v.modelSlug || "").trim().toLowerCase();
            return mk === s1 || mk === s2;
          });

          const spotFailed =
            sameGroupSpot && (sameGroupSpot.ok === 0 || sameGroupSpot.passed === 0);
          const spotPassed =
            sameGroupSpot && sameGroupSpot.ok !== 0 && sameGroupSpot.passed === 1;
          const spotHttpOnly =
            sameGroupSpot && sameGroupSpot.ok === 1 && sameGroupSpot.passed == null;
          const spotCrossGroup =
            sameGroupSpot &&
            sameGroupSpot.group_name &&
            sameGroupSpot.group_name.trim().toLowerCase() !== item.groupName.trim().toLowerCase();

          const probeVerdict = (probe?.verdict || "").trim().toLowerCase();
          const probeFailed = Boolean(probe && FAILING_VERDICTS.has(probeVerdict));
          const probePassed = Boolean(probe && PASSING_VERDICTS.has(probeVerdict));

          const proofStatus: "failed" | "passed" | "http_only" | "none" =
            spotFailed || probeFailed
              ? "failed"
              : spotPassed || probePassed
                ? "passed"
                : spotHttpOnly
                  ? "http_only"
                  : "none";

          return (
            <article
              key={item.key}
              className={`flex min-w-0 flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition-all ${
                isSelectedTarget
                  ? "border-blue-300 bg-blue-50/35 ring-1 ring-blue-500/20 dark:border-blue-700 dark:bg-blue-950/30"
                  : "border-slate-200/85 bg-white hover:border-blue-300/80 hover:shadow-xs dark:border-slate-800 dark:bg-slate-900"
              }`}
            >
              {/* Header: Monogram + Standardized Name + Real Price Anchor */}
              <div className="flex items-start gap-2.5">
                <span
                  aria-hidden="true"
                  className={`flex size-8 shrink-0 items-center justify-center rounded-xl text-xs font-bold uppercase ring-1 ring-inset ring-current/10 ${brandTone}`}
                >
                  {brand.badge}
                </span>
                <div className="min-w-0 flex-1">
                  <div className="flex flex-wrap items-center gap-1">
                    {isSelectedTarget && (
                      <span className="rounded bg-blue-600 px-1.5 py-0.5 text-[9.5px] font-bold text-white">
                        已选模型
                      </span>
                    )}
                    <Link
                      href={`/model/${encodeURIComponent(item.modelSlug)}`}
                      className="truncate text-[13.5px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                      title={displayName}
                    >
                      {displayName}
                    </Link>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCopyId(copyKey, copyModelId)}
                    title={isAliasDiff ? `原站调用名（已改名/前缀）：${copyModelId}` : `点击复制调用名：${copyModelId}`}
                    className={`mt-0.5 inline-flex max-w-full items-center gap-1 font-mono text-[10.5px] transition-colors ${
                      copiedIdx === copyKey
                        ? "text-emerald-600 dark:text-emerald-400"
                        : isAliasDiff
                          ? "text-amber-700 hover:underline dark:text-amber-300"
                          : "text-slate-400 hover:text-blue-600 dark:hover:text-blue-400"
                    }`}
                  >
                    <span className="truncate">{copiedIdx === copyKey ? "已复制调用名" : copyModelId}</span>
                    {copiedIdx === copyKey ? <Check className="h-2.5 w-2.5 shrink-0" /> : <Copy className="h-2.5 w-2.5 shrink-0" />}
                  </button>
                </div>

                <div className="shrink-0 text-right">
                  {item.kind === "call" ? (
                    <div className="text-[13.5px] font-extrabold text-slate-900 dark:text-white">
                      {isRateUnknown ? "—" : `${fmtMoney(item.callCny)}/次`}
                    </div>
                  ) : (
                    <div className="text-[13.5px] font-extrabold text-slate-900 dark:text-white">
                      {isRateUnknown ? "—" : item.monthlyCny != null ? `${passport?.rateGrade === "L-A" ? "" : "≈"}${fmtMoney(item.monthlyCny)}/月` : "按量"}
                    </div>
                  )}
                  {!isRateUnknown && item.kind === "token" && item.savingsPct != null && (
                    <span
                      className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        item.savingsPct >= 0
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {item.monthlyCny === 0 ? "免费" : item.savingsPct >= 0 ? `省 ${item.savingsPct}%` : `高 ${-item.savingsPct}%`}
                    </span>
                  )}
                </div>
              </div>

              {/* PriceGrid (Strictly /1M Token or /次) */}
              <div className="grid grid-cols-3 gap-1.5 rounded-lg bg-slate-50/85 px-2.5 py-1.5 text-[11px] dark:bg-slate-950/60">
                {item.kind === "call" ? (
                  <div className="col-span-3 flex items-center justify-between">
                    <span className="text-slate-400">按次计费单价</span>
                    <span className="font-semibold text-slate-800 dark:text-slate-200">
                      {isRateUnknown ? "汇率未核实" : `${fmtMoney(item.callCny)} / 次`}
                    </span>
                  </div>
                ) : (
                  <>
                    <div className="min-w-0">
                      <div className="text-[10px] text-slate-400">输入 /1M</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {isRateUnknown ? "—" : fmtMoney(item.inputCny)}
                      </div>
                    </div>
                    <div className="min-w-0 text-center">
                      <div className="text-[10px] text-slate-400">输出 /1M</div>
                      <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                        {isRateUnknown ? "—" : fmtMoney(item.outputCny)}
                      </div>
                    </div>
                    <div className="min-w-0 text-right">
                      <div className="text-[10px] text-slate-400">缓存 /1M</div>
                      <div className="font-semibold text-slate-600 dark:text-slate-300 truncate">
                        {isRateUnknown ? "—" : item.cacheCny != null ? fmtMoney(item.cacheCny) : "—"}
                      </div>
                    </div>
                  </>
                )}
              </div>

              {/* Model-Level Telemetry vs Proof Status (NEVER mixes station 0.8s crawl with model TTFT!) */}
              <div className="flex flex-wrap items-center justify-between gap-1.5 text-[10.5px]">
                <div className="flex flex-wrap items-center gap-1.5 text-slate-600 dark:text-slate-300">
                  {perf ? (
                    <span
                      className={`inline-flex items-center gap-1 rounded px-1.5 py-0.5 font-semibold ${
                        (perf.sr ?? 100) >= 90
                          ? "bg-teal-50 text-teal-700 dark:bg-teal-950/60 dark:text-teal-300"
                          : "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300"
                      }`}
                      title={`模型级 24h 遥测：成功率 ${perf.sr ?? "—"}% · 样本 ${perf.reqs ?? "—"} 次 · 首字 ${perf.ttftSec ?? "—"}s · 输出 ${perf.tps ?? "—"} tok/s`}
                    >
                      24h {perf.sr != null ? `${Math.round(perf.sr)}%` : "—"}
                      {perf.ttftSec != null ? ` · 首字 ${perf.ttftSec}s` : ""}
                      {perf.tps != null ? ` · ${Math.round(perf.tps)} tok/s` : ""}
                    </span>
                  ) : probe && (probe.ttftMs || probe.tps) ? (
                    <span className="inline-flex items-center gap-1 rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {probe.ttftMs ? `首字 ${fmtSecZh(probe.ttftMs)}` : ""}
                      {probe.tps ? ` · ${Math.round(probe.tps)} tok/s` : ""}
                    </span>
                  ) : (
                    <span className="text-slate-400">暂无单模型 24h 遥测</span>
                  )}
                </div>

                <div className="flex shrink-0 items-center gap-1">
                  {proofStatus === "passed" && (
                    <span
                      className={`inline-flex items-center gap-0.5 rounded px-1.5 py-0.5 text-[10px] font-bold ${
                        spotCrossGroup
                          ? "bg-amber-50 text-amber-800 ring-1 ring-amber-200 dark:bg-amber-950/60 dark:text-amber-300"
                          : "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                      }`}
                      title={
                        spotCrossGroup
                          ? `该模型实测记录来自「${sameGroupSpot?.group_name}」分组，非当前分组「${item.groupName}」`
                          : "已通过智商题或真伪指纹实测"
                      }
                    >
                      <KeyRound className="h-2.5 w-2.5" />
                      {spotCrossGroup
                        ? `他组真模型(${sameGroupSpot?.group_name})`
                        : probe?.iqPassed != null && probe?.iqTotal
                          ? `✓ 真模型 IQ ${probe.iqPassed}/${probe.iqTotal}`
                          : sameGroupSpot?.iq_score != null
                            ? `✓ 真模型 IQ ${sameGroupSpot.iq_score}`
                            : "✓ 真模型 · 指纹已验"}
                    </span>
                  )}
                  {proofStatus === "failed" && (
                    <span
                      className="inline-flex items-center gap-0.5 rounded bg-rose-50 px-1.5 py-0.5 text-[10px] font-bold text-rose-700 dark:bg-rose-950/60 dark:text-rose-300"
                      title="检测到该模型实测失败、疑似降智或套壳异常"
                    >
                      <ShieldAlert className="h-2.5 w-2.5" />
                      {probeVerdict === "fake"
                        ? "✕ 疑似套壳"
                        : probeVerdict === "downgraded"
                          ? "✕ 疑似降智"
                          : "✕ 验真未通过"}
                    </span>
                  )}
                  {proofStatus === "http_only" && (
                    <span className="rounded bg-slate-100 px-1.5 py-0.5 text-[10px] font-medium text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      ○ 仅HTTP连通·待验真
                    </span>
                  )}
                  {proofStatus === "none" && (
                    <span className="rounded bg-slate-100/80 px-1.5 py-0.5 text-[10px] text-slate-500 dark:bg-slate-800/80 dark:text-slate-400">
                      未测真假
                    </span>
                  )}
                </div>
              </div>

              {/* Footer: Group + Real Detail/Setup/Test Triggers */}
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
                <span className="truncate text-slate-500 dark:text-slate-400" title={groupStd.summary || groupStd.label}>
                  {item.groupName}
                  {groupMeta ? ` ×${groupMeta.ratio}` : ""}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onInspectRow(item)}
                    className="rounded px-1.5 py-0.5 font-medium text-slate-600 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800"
                  >
                    详情
                  </button>
                  <Link
                    href={buildSetupHref(item.modelSlug, copyModelId)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                  >
                    <Wrench className="h-2.5 w-2.5" /> 配客户端
                  </Link>
                  <Link
                    href={buildPlaygroundHref(item.modelSlug, copyModelId)}
                    title={`带入「${station.name}」此线路到实测沙盒`}
                    className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-0.5 font-medium text-slate-600 hover:border-blue-300 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
                  >
                    <FlaskConical className="h-2.5 w-2.5" /> 实测
                  </Link>
                </div>
              </div>
            </article>
          );
        })}
      </div>
    </div>
  );
}
