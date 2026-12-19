import { useQuery } from "@tanstack/react-query";
import { Link } from "wouter";
import { fmtMoney, type ChannelTagId, type MarketModelTab, type MarketRow, type SiteDetailResponse, type VerifReportItem } from "@relay/shared";
import { fetchMarketRowDetail, fetchSiteDetail, isMaskedDomain, readRowTruth } from "../lib/api";
import { appStore, useAppStore } from "../lib/store";
import { PriceDisclosurePanel } from "./PriceDisclosurePanel";
import { isRateGuarded } from "./PriceDisplay";
import { SevenGateDetailCard, SmartGateActionButton } from "./SevenGateStrip";
import type { Evidence } from "./SiteCommunityTelemetryCard";
import { formatPayMethods, StationZeroOpenDossier } from "./StationZeroOpenDossier";

export type MarketDetailFocus = "overview" | "price" | "mirrors" | "passport" | "verif";

interface Props {
  row: MarketRow;
  model: MarketModelTab;
  focus: MarketDetailFocus;
  onTagClick: (tag: ChannelTagId) => void;
  onPreview: () => void;
  onOutbound: () => void;
  playgroundHref: string;
  onClose: () => void;
}

type SiteDetails = SiteDetailResponse & { observations?: Evidence };
const DIM_LABELS = ["接口稳定", "开站资历", "价格透明", "社区口碑", "响应速度", "防暗涨", "分组干净"];
const VERDICTS: Record<string, string> = {
  authentic: "报告判定通过", verified_live: "调用有响应", pass: "报告判定通过", failed: "未通过", fail: "未通过",
  fake: "疑似套壳", downgraded: "疑似降级", suspect: "存疑", unknown: "未给出结论",
};

function observedAt(value?: string | null) {
  if (!value) return "时间未知";
  const timestamp = Date.parse(value);
  return Number.isFinite(timestamp) && timestamp <= Date.now() ? value : "时间未知";
}

function modelKey(value?: string | null) {
  return (value || "").trim().toLowerCase();
}

// Both feeds can contain the same report. Never combine unrelated best-case metrics or
// supply a passing verdict, group or test timestamp from the current price quote.
function stationReports(row: MarketRow, details?: SiteDetails) {
  const reports = new Map<string, VerifReportItem>();
  const add = (report: VerifReportItem) => {
    const key = JSON.stringify([report.modelSlug, report.tier, report.sourceName, report.verifiedAt, report.verdict]);
    const previous = reports.get(key);
    reports.set(key, {
      ...report,
      sourceUrl: report.sourceUrl || previous?.sourceUrl || null,
      summary: report.summary || previous?.summary || null,
      cacheHitRate: report.cacheHitRate ?? previous?.cacheHitRate,
      iqPassed: report.iqPassed ?? previous?.iqPassed,
      iqTotal: report.iqTotal ?? previous?.iqTotal,
    });
  };
  for (const report of row.verifReports ?? []) add(report);
  for (const report of details?.verifications ?? []) add({ ...report, sourceUrl: report.proofUrl ?? null });
  const latest = details?.latestVerification;
  if (latest) add({ ...latest, sourceUrl: latest.proofUrl ?? null });
  return Array.from(reports.values());
}

function Report({ item }: { item: VerifReportItem }) {
  const knownModel = item.modelSlug && modelKey(item.modelSlug) !== "unknown";
  const verdict = modelKey(item.verdict);
  const sourceUrl = item.sourceUrl?.trim();
  return (
    <li className="space-y-0.5 border-l-2 border-slate-200 pl-2 dark:border-slate-700">
      <div className="flex flex-wrap gap-x-2">
        <strong>{item.sourceName || "来源未记录"}</strong>
        {item.tier && <span>{item.tier}</span>}
        <span className={/^(fake|downgraded|suspect|fail|failed)$/.test(verdict) ? "text-rose-600 dark:text-rose-400" : undefined}>
          {VERDICTS[verdict] || item.verdict || "未给出结论"}
        </span>
        {sourceUrl?.startsWith("https://") && <a className="text-blue-600 hover:underline dark:text-blue-400" href={sourceUrl} target="_blank" rel="noopener noreferrer">报告来源 ↗</a>}
      </div>
      <p>{knownModel ? item.modelSlug : "站级 · 型号未记录"} · 分组未记录 · {observedAt(item.verifiedAt)}</p>
      <div className="flex flex-wrap gap-x-2">
        {item.iqPassed != null && item.iqTotal != null && item.iqTotal > 0 && <span>题目通过 {item.iqPassed}/{item.iqTotal}</span>}
        {item.ttftMs != null && item.ttftMs > 0 && <span>首字 {item.ttftMs} ms</span>}
        {item.tps != null && <span>{item.tps} tok/s</span>}
        {item.cacheHitRate != null && <span>缓存命中 {Math.round(item.cacheHitRate * 100)}%</span>}
        {item.uptime24h != null && <span>报告 24h 在线率 {item.uptime24h}% · 样本数未记录</span>}
      </div>
      {item.summary && <p>{item.summary}</p>}
    </li>
  );
}

function VerificationEvidence({ row, model, details, playgroundHref }: Pick<Props, "row" | "model" | "playgroundHref"> & { details?: SiteDetails }) {
  const slug = row.quote.modelSlug || model.slug;
  const targets = new Set([slug, model.canonical].map(modelKey).filter((key) => key && key !== "unknown"));
  const matches = (name?: string | null) => targets.has(modelKey(name));
  const reports = stationReports(row, details);
  const matchingReports = reports.filter((report) => matches(report.modelSlug));
  const otherReports = reports.filter((report) => !matches(report.modelSlug));
  const observations = details?.observations;
  const spots = (observations?.spots ?? []).filter((spot) => matches(spot.model_slug));
  const perf = observations?.publicTelemetry?.perfByModel?.find((item) => matches(item.model));
  const summary = row.modelVerif;
  const truth = readRowTruth(row);
  const probeTime = summary?.level === "model_verified" && summary.ttftMs === truth.modelProbedTtftMs && summary.sourceName === truth.modelProbeSource
    ? summary.verifiedAt
    : null;
  const startKeyTest = () => appStore.openKeyTester(
    row.siteToken || row.domain, row.name, isMaskedDomain(row.domain) ? undefined : `https://${row.domain}`,
    {
      model: slug,
      rawModel: row.quote.rawModelName || undefined,
      group: row.quote.groupName || undefined,
      protocol: slug.toLowerCase().includes("claude") && row.hasAnthropic ? "anthropic" : "openai",
    },
  );
  return (
    <section className="min-w-0 space-y-2">
      <h4 className="font-semibold text-slate-900 dark:text-slate-100">验证证据 · {slug}</h4>
      <p>协议声明：{row.quote.protocols?.join(" / ") || "未标注"}。兼容接口、首字耗时或少量题目不能证明后端模型身份。</p>
      {matchingReports.length ? (
        <ul className="space-y-2">{matchingReports.map((item, i) => <Report key={i} item={item} />)}</ul>
      ) : <p>暂无本模型的公开报告。</p>}
      {summary && summary.level !== "unverified" && (
        <p>{summary.level === "model_verified" ? "本模型摘要" : "站级摘要（未覆盖本模型）"} · {summary.sourceName || "来源未记录"} · 分组未记录 · {observedAt(summary.verifiedAt)}
          {summary.verdict && ` · ${VERDICTS[modelKey(summary.verdict)] || summary.verdict}`}
          {summary.uptime24h != null && ` · 24h 在线率 ${summary.uptime24h}%（样本数未记录）`}
        </p>
      )}
      {truth.hasModelProbedTtft && truth.modelProbedTtftMs != null && truth.modelProbedTtftMs > 0 && (
        <p>模型历史首字 {truth.modelProbedTtftMs} ms{truth.modelProbedTps != null && ` · ${truth.modelProbedTps} tok/s`} · {truth.modelProbeSource || "来源未记录"} · 分组未记录 · {observedAt(probeTime)}</p>
      )}
      {otherReports.length > 0 && (
        <details>
          <summary className="cursor-pointer text-blue-700 dark:text-blue-400">站级与其他型号报告（不计入当前模型）</summary>
          <ul className="mt-2 space-y-2">{otherReports.map((item, i) => <Report key={i} item={item} />)}</ul>
        </details>
      )}
      <div>
        <h5 className="font-semibold">本站抽测 · 单次记录</h5>
        {spots.length ? spots.map((spot, index) => (
          <p key={index}>
            {spot.model_slug} · {spot.group_name || "分组未记录"}
            {spot.group_name && row.quote.groupName && spot.group_name !== row.quote.groupName && "（其他分组）"}
            {` · ${spot.source_kind || "来源未记录"} · ${observedAt(spot.observed_at)} · `}
            {spot.ok === 0 || spot.passed === 0 ? "未通过" : spot.passed === 1 ? "抽测通过" : spot.ok === 1 ? "仅 HTTP 响应" : "结果未记录"}
            {spot.ttft_ms != null && spot.ttft_ms > 0 && ` · 首字 ${spot.ttft_ms} ms`}
          </p>
        )) : <p>暂无本模型抽测记录。</p>}
      </div>
      <div>
        <h5 className="font-semibold">站方公开数据 · 非独立抽测</h5>
        {perf ? <p>{perf.model} · 分组与采集时间未记录 · 24h 窗口 · 请求数 {perf.reqs ?? "未记录"} · 成功率 {perf.sr != null ? `${perf.sr}%` : "未记录"}</p> : <p>暂无本模型公开遥测。</p>}
        {observations?.l1 && <p>站方渠道快照 · {observedAt(observations.l1.observed_at)} · 站级渠道数 {observations.l1.channels?.length ?? "未记录"}</p>}
      </div>
      <div className="rp-no-print flex flex-wrap items-center gap-3">
        <button type="button" onClick={startKeyTest} className="rounded-md bg-blue-600 px-3 py-2 font-semibold text-white hover:bg-blue-700">用我的 Key 测试</button>
        <Link href={playgroundHref} className="text-blue-700 hover:underline dark:text-blue-400">进入实测沙盒 →</Link>
      </div>
    </section>
  );
}

function StationObservations({ row, details }: { row: MarketRow; details?: SiteDetails }) {
  const truth = readRowTruth(row);
  const latestDay = details?.recentHealthDays?.filter((day) => day.dayUtc && day.checksTotal > 0).sort((a, b) => b.dayUtc.localeCompare(a.dayUtc))[0];
  return (
    <section className="space-y-1">
      <h4 className="font-semibold text-slate-900 dark:text-slate-100">历史站点观测 · 非模型可用率</h4>
      <p>30 天可达率 {row.uptime30d != null ? `${row.uptime30d}%` : "未记录"} · 该窗口样本总数未记录。站级 HTTP 中位耗时 {row.medianMs != null ? `${row.medianMs} ms` : "未记录"}。</p>
      {truth.uptimeSamples != null && truth.uptimeSamples > 0 && (
        <p>历史摘要 {truth.uptimeSamples} 格，可能由比例重建，不代表实测次数。逐格来源与时间未知。</p>
      )}
      <p>{latestDay ? `按日统计：${latestDay.dayUtc} UTC，成功 ${latestDay.checksOk}/${latestDay.checksTotal} 次` : "暂无按日巡检记录"} · 单次采样时间未记录</p>
      {truth.externalStationLatencyMs != null && <p>外部站级响应 {truth.externalStationLatencyMs} ms · {truth.externalProbeSource || "来源未记录"} · 时间未记录</p>}
      <details>
        <summary className="cursor-pointer text-blue-700 dark:text-blue-400">站点综合指标 {row.score} · 查看各维度</summary>
        <div className="flex flex-wrap gap-x-3">
          {DIM_LABELS.map((label, i) => <span key={label}>{label} {row.dims?.[i] ?? "未记录"}</span>)}
        </div>
      </details>
    </section>
  );
}

function PriceHistory({ row, modelSlug, guarded }: { row: MarketRow; modelSlug: string; guarded: boolean }) {
  const siteId = row.siteToken || row.domain;
  // Same query as PriceDisclosurePanel: one shared request, no extra polling or history fetch.
  const { data } = useQuery({
    queryKey: ["market-row-detail", siteId, modelSlug],
    queryFn: () => fetchMarketRowDetail(siteId, modelSlug),
    staleTime: 120_000,
  });
  if (!data) return null;
  const history = data.priceHistory?.filter((point) => point.day && Number.isFinite(point.price)) ?? [];
  const first = history[0];
  const last = history.at(-1);
  const trend = !first || !last || history.length < 2
    ? "历史记录不足，暂无可比变化"
    : `该模型输入价（分组未标注）：${first.day} ${fmtMoney(first.price)} → ${last.day} ${fmtMoney(last.price)} / 百万 Token`;
  return <p>价格变化 · {guarded ? "折算系数待核，暂不比较人民币价格" : trend}</p>;
}

export function MarketStationDetails({ row, model, focus, onTagClick, onPreview, onOutbound, playgroundHref, onClose }: Props) {
  const { authToken, unfilteredMode } = useAppStore();
  const siteId = row.siteToken || row.domain;
  const canQuery = Boolean(row.siteToken || !isMaskedDomain(row.domain));
  const modelSlug = row.quote.modelSlug || model.slug;
  const truth = readRowTruth(row);
  const query = useQuery<SiteDetails>({
    queryKey: ["site-detail", siteId, Boolean(authToken), unfilteredMode],
    queryFn: () => fetchSiteDetail(siteId),
    enabled: canQuery,
    staleTime: 120_000,
    retry: false,
    refetchOnWindowFocus: false,
  });
  const details = query.data?.ok ? query.data : undefined;
  const dossier = row.dossier ?? details?.station?.dossier;
  const passport = row.passport ?? details?.passport;
  const guarded = isRateGuarded(passport);
  const rateGate = passport?.gates?.find((gate) => gate.key === "rate");
  const group = row.quote.groupName?.trim();
  const params = new URLSearchParams({ model: modelSlug });
  if (group) params.set("group", group);
  const detailHref = `${row.siteToken ? "/s" : "/site"}/${encodeURIComponent(siteId)}?${params}`;
  const minTopup = dossier?.minTopupCny ?? row.minTopupCny;
  const methods = formatPayMethods(dossier?.payMethods ?? passport?.payMethods);
  const quotes = details?.flagshipQuotes?.slice(0, 6) ?? [];
  const priceFirst = focus === "price" || focus === "mirrors";
  const evidence = <VerificationEvidence row={row} model={model} details={details} playgroundHref={playgroundHref} />;
  const prices = canQuery ? (
    <div className="min-w-0 space-y-2 overflow-x-auto">
      <PriceHistory row={row} modelSlug={modelSlug} guarded={guarded} />
      <PriceDisclosurePanel
        domain={row.domain} siteToken={row.siteToken} stationName={row.name}
        modelSlug={modelSlug} modelDisplayName={model.displayName || modelSlug}
        activeGroupName={group} highlightMirrors={focus === "mirrors"}
        passport={passport} truth={truth} onClose={onClose}
      />
    </div>
  ) : null;
  return (
    <section aria-label={`${row.name}站点详情`} className="min-w-0 space-y-3 rounded-xl border border-blue-200/80 bg-white p-3 text-left text-xs leading-relaxed text-slate-600 [overflow-wrap:anywhere] dark:border-blue-900/60 dark:bg-slate-950 dark:text-slate-300">
      <header className="flex flex-wrap items-start justify-between gap-2">
        <div className="min-w-0">
          <h3 className="text-sm font-semibold text-slate-900 dark:text-slate-100">{row.name || row.domain} · {model.displayName || modelSlug}</h3>
          <p>报价分组：{group || "未记录"}{row.quote.groupRatio != null && ` ×${row.quote.groupRatio}`} · 调用名：{row.quote.rawModelName || modelSlug}</p>
          <p>站点公开报价 · 抓取：{observedAt(row.quote.fetchedAt)}（非模型测试时间）</p>
        </div>
        <div className="rp-no-print flex flex-wrap items-center gap-3 text-blue-700 dark:text-blue-400">
          <SmartGateActionButton
            passport={passport} domain={row.domainMasked || row.domain} siteToken={row.siteToken} name={row.name}
            compact onOpenPreview={onPreview} onOpenCompanion={onPreview} onOpenOutbound={onOutbound}
          />
          {canQuery ? <Link href={detailHref}>完整档案 →</Link> : (
            <button type="button" onClick={() => appStore.openAuthGate("登录后即可查看站点完整档案、全模型报价与真实地址", "register")}>登录查看完整档案</button>
          )}
          <button type="button" onClick={onClose}>收起详情</button>
        </div>
      </header>
      {!canQuery ? <p>站点标识受限，暂无法加载完整档案与分组价格。</p> : query.isLoading ? (
        <p role="status">正在加载旗舰参考价、站点观测和报告…</p>
      ) : query.isError || !details ? (
        <p role="alert" className="text-rose-600">站点档案加载失败，当前仅展示列表已收录的证据。 <button type="button" disabled={query.isFetching} className="underline" onClick={() => void query.refetch()}>重试</button></p>
      ) : null}
      <p className={guarded || truth.rateExpired ? "text-amber-700 dark:text-amber-400" : undefined}>
        价格折算：{guarded ? (rateGate?.summary || "充值系数未核实或存在冲突，人民币折算待核") : row.topupPrice != null ? `¥${row.topupPrice} / 1 美元站内额度` : "充值系数未记录"}
        {passport?.rateGrade && ` · ${passport.rateGrade}`}{truth.rateEvidence && ` · ${truth.rateEvidence}`}
        {rateGate?.probedAt && ` · 核对时间 ${observedAt(rateGate.probedAt)}`}
        {(truth.rateExpired || rateGate?.expired) && " · 核验已过期"}。公开报价不等于账单实扣。
        {minTopup != null && ` 起充 ${fmtMoney(minTopup)}`}{methods && ` · 支付 ${methods}`}
      </p>
      {focus === "passport" && passport && <SevenGateDetailCard passport={passport} />}
      {priceFirst && prices}
      <div className="grid gap-4 border-t border-slate-200 pt-3 lg:grid-cols-2 dark:border-slate-800">
        {focus === "verif" && evidence}
        <div className="min-w-0 space-y-3">
          <StationObservations row={row} details={details} />
          <section className="space-y-1">
            <h4 className="font-semibold text-slate-900 dark:text-slate-100">旗舰参考价 · 站点档案（最多 6 条）</h4>
            {details && <p>档案采集 {observedAt(details.station?.fetchedAt)} · 输入 / 输出 / 缓存（元 / 百万 Token）</p>}
            {quotes.length ? quotes.map((quote, i) => (
              <div key={`${quote.modelSlug}-${i}`} className="flex flex-wrap justify-between gap-x-2">
                <span>{quote.displayName || quote.modelSlug} · {quote.groupName || "分组未记录"}</span>
                <span className="tnum">{guarded ? "折算待核" : [quote.inputCny, quote.outputCny, quote.cacheCny].map((amount) => amount == null ? "—" : fmtMoney(amount)).join(" / ")}</span>
              </div>
            )) : !query.isLoading && <p>暂无旗舰参考价。</p>}
          </section>
        </div>
        {focus !== "verif" && evidence}
      </div>
      {!priceFirst && prices}
      <StationZeroOpenDossier dossier={dossier} modelGroups={row.modelGroups} channelTags={row.channelTags} siteId={siteId} mode="expanded-panel" onTagClick={onTagClick} onOpenShots={onPreview} />
      {focus !== "passport" && passport && <details><summary className="cursor-pointer">站点体检 · 查看逐关记录</summary><SevenGateDetailCard passport={passport} /></details>}
    </section>
  );
}
