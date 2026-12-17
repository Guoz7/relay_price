import { Link } from "wouter";
import { Check, Copy, FlaskConical, KeyRound, Wrench } from "lucide-react";
import {
  fmtMoney,
  resolveModelBrand,
  standardizeGatewayGroup,
  standardizeModelName,
  type SiteDetailResponse,
} from "@relay/shared";
import { StabilityMeter } from "./StabilityMeter";
import type { Evidence, SiteVerifItem } from "./SiteCommunityTelemetryCard";

type FlagshipQuote = SiteDetailResponse["flagshipQuotes"][number];

export interface SiteModelShowcaseGridProps {
  quotes: readonly FlagshipQuote[];
  station: SiteDetailResponse["station"];
  passport?: SiteDetailResponse["passport"];
  selectedGroupName: string | null;
  ratioScale: number;
  urlModelParam: string;
  copiedIdx: string | null;
  observations?: Evidence | null;
  verifList: readonly SiteVerifItem[];
  onCopyId: (copyKey: string, modelIdText: string) => void;
  buildSetupHref: (modelSlug?: string, rawModel?: string | null) => string;
  buildPlaygroundHref: (modelSlug?: string) => string;
  onFilterTableToModel: (modelSlug: string) => void;
}

function calcSimulatedSavingsPct(
  origMonthlyCny: number | null | undefined,
  origSavingsPct: number | null | undefined,
  simMonthlyCny: number | null,
): number | null {
  if (origSavingsPct == null || simMonthlyCny == null || origMonthlyCny == null || origMonthlyCny <= 0) {
    return origSavingsPct ?? null;
  }
  const officialBaseline = origMonthlyCny / (1 - origSavingsPct / 100);
  if (!Number.isFinite(officialBaseline) || officialBaseline <= 0) return origSavingsPct;
  return Math.round((1 - simMonthlyCny / officialBaseline) * 100);
}

export function SiteModelShowcaseGrid({
  quotes,
  station,
  passport,
  selectedGroupName,
  ratioScale,
  urlModelParam,
  copiedIdx,
  observations,
  verifList,
  onCopyId,
  buildSetupHref,
  buildPlaygroundHref,
  onFilterTableToModel,
}: SiteModelShowcaseGridProps) {
  if (!quotes.length) return null;

  const groupMeta = selectedGroupName
    ? station.groups.find((g) => g.name.trim().toLowerCase() === selectedGroupName.trim().toLowerCase())
    : null;
  const groupStd = standardizeGatewayGroup(selectedGroupName || "default", groupMeta?.desc, groupMeta?.caveats);
  const perfList = observations?.publicTelemetry?.perfByModel ?? [];
  const spots = observations?.spots ?? [];

  return (
    <div className="space-y-2 border-b border-slate-100 pb-4 dark:border-slate-800">
      <div className="flex flex-wrap items-center justify-between gap-2 text-xs">
        <div className="flex items-center gap-2">
          <h3 className="font-semibold text-slate-900 dark:text-white">
            主力精选模型（{quotes.length} 款）
          </h3>
          <span className="text-[11px] text-slate-400">
            按当前渠道组「{selectedGroupName || "default"} ×{ratioScale}」折算 · 优先展示关键型号与实测证据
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

      <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2 lg:grid-cols-3 tnum">
        {quotes.slice(0, 6).map((q) => {
          const s1 = q.modelSlug.toLowerCase();
          const s2 = q.canonical.toLowerCase();
          const isSelectedTarget =
            Boolean(urlModelParam) &&
            (s1 === urlModelParam.toLowerCase() || s2 === urlModelParam.toLowerCase());

          const brand = resolveModelBrand(q.modelSlug);
          const brandTone =
            brand.tone === "orange"
              ? "bg-orange-50 text-orange-700 dark:bg-orange-950 dark:text-orange-300"
              : brand.tone === "emerald"
                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950 dark:text-emerald-300"
                : brand.tone === "violet"
                  ? "bg-violet-50 text-violet-700 dark:bg-violet-950 dark:text-violet-300"
                  : "bg-blue-50 text-blue-700 dark:bg-blue-950 dark:text-blue-300";

          const qRawName =
            "rawModelName" in q && typeof (q as Record<string, unknown>).rawModelName === "string"
              ? String((q as Record<string, unknown>).rawModelName)
              : null;
          const copyModelId = qRawName || q.canonical;
          const isAliasDiff = Boolean(qRawName) && qRawName!.toLowerCase() !== q.canonical.toLowerCase();
          const copyKey = `card:${q.modelSlug}`;
          const displayName = standardizeModelName(q.modelSlug, q.canonical);

          const mon = q.monthlyCny != null ? q.monthlyCny * ratioScale : null;
          const pi = q.inputCny != null ? q.inputCny * ratioScale : null;
          const po = q.outputCny != null ? q.outputCny * ratioScale : null;
          const effSavings = calcSimulatedSavingsPct(q.monthlyCny, q.savingsPct, mon);
          const isRateUnknown = passport?.rateGrade === "L-D" && mon !== 0;

          const perf = perfList.find((m) => {
            const mk = m.model.trim().toLowerCase();
            return mk === s1 || mk === s2;
          });
          const spot = spots.find((s) => {
            const mk = (s.model_slug || "").trim().toLowerCase();
            return mk === s1 || mk === s2;
          });
          const probe = verifList.find((v) => {
            const mk = (v.modelSlug || "").trim().toLowerCase();
            return mk === s1 || mk === s2;
          });

          const modelVerifLevel: "model_verified" | "station_only" | "unverified" =
            spot || probe ? "model_verified" : station.verifLevel === "L2+" || station.verifLevel === "L4+" ? "station_only" : "unverified";

          return (
            <article
              key={q.modelSlug}
              className={`flex min-w-0 flex-col justify-between gap-2.5 rounded-xl border p-3.5 transition-all ${
                isSelectedTarget
                  ? "border-blue-300 bg-blue-50/35 ring-1 ring-blue-500/20 dark:border-blue-700 dark:bg-blue-950/30"
                  : "border-slate-200/85 bg-white hover:border-blue-300/80 hover:shadow-xs dark:border-slate-800 dark:bg-slate-900"
              }`}
            >
              {/* Header: Brand Avatar + Standardized Name + Monthly Anchor */}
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
                        当前选中
                      </span>
                    )}
                    <Link
                      href={`/model/${encodeURIComponent(q.modelSlug)}`}
                      className="truncate text-[13.5px] font-semibold text-slate-900 hover:text-blue-600 dark:text-white dark:hover:text-blue-400"
                      title={displayName}
                    >
                      {displayName}
                    </Link>
                  </div>
                  <button
                    type="button"
                    onClick={() => onCopyId(copyKey, copyModelId)}
                    title={isAliasDiff ? `原站调用别名：${copyModelId}（点击复制）` : `点击复制调用名：${copyModelId}`}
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
                  <div className="text-[13.5px] font-extrabold text-slate-900 dark:text-white">
                    {isRateUnknown ? "—" : mon != null ? `${passport?.rateGrade === "L-A" ? "" : "≈"}${fmtMoney(mon)}/月` : "—"}
                  </div>
                  {!isRateUnknown && effSavings != null && (
                    <span
                      className={`mt-0.5 inline-block rounded px-1.5 py-0.5 text-[10px] font-semibold ${
                        effSavings >= 0
                          ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                          : "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {mon === 0 ? "免费" : effSavings >= 0 ? `比官网省 ${effSavings}%` : `高于官网 ${-effSavings}%`}
                    </span>
                  )}
                </div>
              </div>

              {/* Clean Input / Output Pricing Box */}
              <div className="grid grid-cols-2 gap-2 rounded-lg bg-slate-50/85 px-2.5 py-1.5 text-[11px] dark:bg-slate-950/60">
                <div className="min-w-0">
                  <div className="text-[10px] text-slate-400">输入 (每百万)</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {isRateUnknown ? "待核汇率" : fmtMoney(pi)}
                  </div>
                </div>
                <div className="min-w-0 text-right">
                  <div className="text-[10px] text-slate-400">输出 (每百万)</div>
                  <div className="font-semibold text-slate-800 dark:text-slate-200 truncate">
                    {isRateUnknown ? "待核汇率" : fmtMoney(po)}
                  </div>
                </div>
              </div>

              {/* First-Hand StabilityMeter Component + 24h Telemetry / Key IQ Badges */}
              <div className="flex flex-wrap items-center justify-between gap-1.5">
                <StabilityMeter
                  scope="model"
                  compact
                  uptime30d={station.uptime30d}
                  medianMs={station.medianMs}
                  hbStrip={station.hbStrip}
                  verifLevel={station.verifLevel}
                  modelVerifLevel={modelVerifLevel}
                  defaultGroupAvailable={!selectedGroupName || selectedGroupName === "default"}
                  truth={{
                    hasModelProbedTtft: Boolean(perf?.ttftSec || probe?.ttftMs || spot?.ttft_ms),
                    modelProbedTtftMs:
                      probe?.ttftMs ?? spot?.ttft_ms ?? (perf?.ttftSec != null ? Math.round(perf.ttftSec * 1000) : null),
                    modelProbedTps: probe?.tps ?? perf?.tps ?? null,
                    modelProbeSource: probe?.sourceName || (perf ? "24h实况" : null),
                    uptimeSamples: null,
                    externalStationLatencyMs: null,
                    externalProbeSource: null,
                    siteReachableRecent: station.status === "active",
                  }}
                />
                <div className="flex flex-wrap items-center gap-1">
                  {perf?.sr != null && (
                    <span className="rounded bg-teal-50 px-1.5 py-0.5 text-[10px] font-semibold text-teal-700 dark:bg-teal-950/60 dark:text-teal-300">
                      24h {Math.round(perf.sr)}%
                    </span>
                  )}
                  {(spot || probe) && (
                    <span className="inline-flex items-center gap-0.5 rounded bg-emerald-50 px-1.5 py-0.5 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      <KeyRound className="h-2.5 w-2.5" />
                      {probe?.iqPassed != null && probe?.iqTotal ? `IQ ${probe.iqPassed}/${probe.iqTotal}` : spot?.iq_score != null ? `IQ ${spot.iq_score}` : "Key已验"}
                    </span>
                  )}
                </div>
              </div>

              {/* Footer: Group + Quick Actions */}
              <div className="flex items-center justify-between gap-2 border-t border-slate-100 pt-2 text-[11px] dark:border-slate-800">
                <span className="truncate text-slate-500 dark:text-slate-400" title={groupStd.summary || groupStd.label}>
                  {groupStd.label}
                </span>
                <div className="flex shrink-0 items-center gap-1.5">
                  <button
                    type="button"
                    onClick={() => onFilterTableToModel(q.canonical)}
                    className="rounded px-1.5 py-0.5 font-medium text-slate-500 hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800"
                  >
                    明细
                  </button>
                  <Link
                    href={buildSetupHref(q.modelSlug, copyModelId)}
                    className="inline-flex items-center gap-1 rounded-md border border-emerald-200/90 bg-emerald-50/75 px-2 py-0.5 font-semibold text-emerald-700 hover:bg-emerald-600 hover:text-white dark:border-emerald-800 dark:bg-emerald-950/55 dark:text-emerald-300"
                  >
                    <Wrench className="h-2.5 w-2.5" /> 配端
                  </Link>
                  <Link
                    href={buildPlaygroundHref(q.modelSlug)}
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
