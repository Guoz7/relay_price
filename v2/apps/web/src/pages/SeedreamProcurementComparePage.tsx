import { useMemo, useState } from "react";
import { ArrowUpRight } from "lucide-react";
import raw from "./seedream-sourcing.json?raw";

type SourcingRow = {
  domain: string;
  track: "standard" | "uncensored";
  slug: string;
  rank: number;
  score: number;
  tier: string;
  kind: string;
  group: string;
  rawModel: string;
  callCny: number | null;
  publicCallCny: number | null;
  inCny: number | null;
  outCny: number | null;
  discountPct: number | null;
  rateGrade: string;
  walletRate: number | null;
  loggedIn: boolean;
  modelMissingPostLogin: boolean;
  testKeyReady: boolean;
  testKeyGroup: string;
  shotsCaptured: number;
  verifiedNote: string;
  uptime30d: number | null;
  medianMs: number | null;
  domainAgeDays: number | null;
  modelCount: number | null;
  trafficRank: number | null;
  clusterId: string;
  onboardingGate: string;
  minTopupCny: number | null;
  payMethods: string;
  contact: string;
  notice: string;
  loginUrl: string;
  topupUrl: string;
  pricingUrl: string;
};

type SourcingPayload = {
  generatedAt: string;
  stdRunId: string;
  uncRunId: string;
  officialBaseline: {
    provider: string;
    model: string;
    t2iRegularCny: number;
    t2iHdCny: number;
    inputRefImageCny: number;
  };
  currentProduction: {
    standardStatus: string;
    uncensoredModel: string;
    uncensoredChannel: string;
    uncensoredBuyCny: number;
    uncensoredSellCny: number;
    uncensoredHealth: string;
  };
  metrics: {
    inputPool: number;
    extraScannedOutside8560: number;
    stdActiveStations: number;
    uncActiveStations: number;
    stdShortlisted: number;
    uncShortlisted: number;
    loggedInVerified: number;
    trapsEliminated: number;
  };
  traps: Array<{
    domain: string;
    surfaceQuote: string;
    realFinding: string;
    action: string;
  }>;
  rows: SourcingRow[];
};

const FILTERS = [
  "优先试充推荐",
  "标准版 <= ¥0.10/张",
  "无审查版（替代 #162）",
  "已登录实证",
  "有直接商务联系",
  "全部 SOP 入围",
] as const;

function downloadFile(name: string, text: string) {
  const url = URL.createObjectURL(new Blob(["\ufeff", text], { type: "text/plain;charset=utf-8" }));
  const a = document.createElement("a");
  a.href = url;
  a.download = name;
  a.click();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}

function buildInquiryDraft(r: SourcingRow, monthlyImages: number): string {
  const trackLabel = r.track === "uncensored" ? "Seedream 5.5 无审查/NSFW 生图" : "Seedream 5.5 标准版生图";
  const unitText =
    r.kind === "call" && r.callCny != null
      ? `按次 ¥${r.callCny}/张`
      : `按量 ¥${r.inCny ?? "?"}/${r.outCny ?? "?"} /M`;
  return [
    `您好，我们在评估 ${trackLabel}（${r.rawModel}）的批量 API 采购，预计月调用量约 ${monthlyImages.toLocaleString()} 张，用于商业网关稳定接入。`,
    `目前看到贵站「${r.group}」分组报价为 ${unitText}。请协助确认：`,
    `1. 真实充值人民币兑率（1 美元额度对应实付人民币）、大额充值阶梯折扣及最低试充门槛；`,
    `2. 文生图（1K/2K 与 3K/4K 高清档）及图生图（带输入参考图）是否同价一口价，有无额外像素阶梯表达式；`,
    `3. 支持的原生接口（/v1/images/generations、/v1/images/edits 或 /v1/chat/completions）、返回格式（base64 或官方直链）及单账号并发/RPM 上限；`,
    `4. 下游商业转售许可与故障退款/补额度机制。确认无误后我们先做小额试充与三单对账，通过即切入主备流量。`,
  ].join("\n");
}

export function SeedreamProcurementComparePage() {
  const data = useMemo(() => JSON.parse(raw) as SourcingPayload, []);
  const [view, setView] = useState<"工作台" | "登录实证与排雷" | "现网主备与试充单">("工作台");
  const [filter, setFilter] = useState<(typeof FILTERS)[number]>("优先试充推荐");
  const [query, setQuery] = useState("");
  const [page, setPage] = useState(0);
  const [monthlyImagesInput, setMonthlyImagesInput] = useState("30000");
  const [selected, setSelected] = useState<string[]>([
    "wcf.coderapi.vip",
    "2api.988236.xyz",
    "suanliai.top",
    "shendun.vip",
    "botcf.com",
  ]);
  const [copiedDomain, setCopiedDomain] = useState("");

  const monthlyImages = Math.max(0, Number(monthlyImagesInput) || 0);

  const filtered = useMemo(() => {
    const q = query.trim().toLowerCase();
    return data.rows.filter((r) => {
      if (
        q &&
        ![r.domain, r.group, r.rawModel, r.tier, r.contact, r.payMethods, r.notice, r.verifiedNote]
          .join(" ")
          .toLowerCase()
          .includes(q)
      ) {
        return false;
      }
      switch (filter) {
        case "优先试充推荐":
          return (
            !r.modelMissingPostLogin &&
            (r.tier === "标准版已核实优先" || r.tier === "无审查优先试充" || r.tier === "标准版低价优先")
          );
        case "标准版 <= ¥0.10/张":
          return r.track === "standard" && r.kind === "call" && r.callCny != null && r.callCny <= 0.1 && !r.modelMissingPostLogin;
        case "无审查版（替代 #162）":
          return r.track === "uncensored";
        case "已登录实证":
          return r.loggedIn;
        case "有直接商务联系":
          return Boolean(r.contact) && !r.modelMissingPostLogin;
        default:
          return true;
      }
    });
  }, [data.rows, filter, query]);

  const chosenRows = useMemo(
    () => data.rows.filter((r) => selected.includes(r.domain) && !r.modelMissingPostLogin),
    [data.rows, selected],
  );

  const toggleSelect = (domain: string) => {
    setSelected((prev) => (prev.includes(domain) ? prev.filter((d) => d !== domain) : [...prev, domain]));
  };

  const exportInquiries = () => {
    const text = chosenRows
      .map((r) => `=== ${r.domain} (${r.track === "uncensored" ? "无审查" : "标准版"} · ${r.contact || "站内工单"}) ===\n${buildInquiryDraft(r, monthlyImages || 30000)}`)
      .join("\n\n");
    downloadFile("Seedream-5.5-采购询价草稿.txt", text);
  };

  const exportPilotCsv = () => {
    const header =
      "站点,赛道,目标分组,上游型号,标称单价(元/张),实付充值(元),到账额度,接口形态(generations/edits/chat),测试分辨率,实测返回像素,耗时ms,扣前额度,扣后额度,单张实扣成本(元),三单漂移率(%),验收结论";
    const lines = chosenRows.flatMap((r) =>
      ["文生图-常规2K", "图生图-编辑"].map((scene) =>
        [r.domain, r.track, r.group, r.rawModel, r.callCny ?? "", "", "", "", scene, "", "", "", "", "", "", ""].join(","),
      ),
    );
    downloadFile("Seedream-5.5-Gate2试充三单对账表.csv", [header, ...lines].join("\r\n"));
  };

  const btnCls =
    "rounded-lg border px-3 py-1.5 text-xs font-medium hover:border-blue-500 disabled:opacity-40 transition-colors";

  return (
    <div className="space-y-4 text-sm">
      <div className="flex flex-wrap items-center justify-between gap-2">
        <div>
          <h1 className="text-2xl font-bold">Seedream 5.5 企业采购工作台 · 标准版上新 & 无审查替换</h1>
          <p className="text-xs opacity-75">
            SOP 批次：标准版 <code>{data.stdRunId}</code> · 无审查版 <code>{data.uncRunId}</code> · 全库零密钥落盘
          </p>
        </div>
        <a className="text-xs font-semibold text-blue-600 underline" href="/procurement/gemini">
          切换至 Gemini 采购对比 →
        </a>
      </div>

      {/* KPI Cards */}
      <div className="grid grid-cols-2 gap-2 lg:grid-cols-6">
        {[
          ["全库扫描基数", `${data.metrics.inputPool.toLocaleString()} + ${data.metrics.extraScannedOutside8560.toLocaleString()}`],
          ["活跃在售站点", `标准 ${data.metrics.stdActiveStations} / 无审查 ${data.metrics.uncActiveStations}`],
          ["SOP 入围候选", `标准 ${data.metrics.stdShortlisted} / 无审查 ${data.metrics.uncShortlisted}`],
          ["官方常规基准", `¥${data.officialBaseline.t2iRegularCny}/张 (高清 ¥${data.officialBaseline.t2iHdCny})`],
          ["现网 #162 无审查", `¥${data.currentProduction.uncensoredBuyCny}/张 · 503故障`],
          ["登录实证 / 已排雷", `${data.metrics.loggedInVerified} 站已登 / ${data.metrics.trapsEliminated} 陷阱剔除`],
        ].map(([k, v]) => (
          <div key={k} className="rounded-lg border p-3">
            <div className="text-xs opacity-75">{k}</div>
            <strong className="text-base tabular-nums">{v}</strong>
          </div>
        ))}
      </div>

      {/* Production Alert Banner */}
      <div className="rounded-xl border border-amber-400/60 bg-amber-50/60 p-3 text-xs leading-6 dark:bg-amber-950/30">
        <div>
          <strong>现网缺口与紧急替换目标：</strong>
          ① 本站 <code>default</code> / <code>图片通用</code> 组尚未上架标准版 <code>seedream-5.5</code>（对标火山方舟常规档{" "}
          <b>¥0.13/张</b>，SOP 已筛出 <b>¥0.036–¥0.12/张</b> 的 1:1 人民币高在线源）；② 本站 <code>无审查图片</code> 组现役{" "}
          <code>{data.currentProduction.uncensoredChannel}</code> 进货价 <b>¥0.50/次</b> 且当前{" "}
          <span className="font-semibold text-rose-600 dark:text-rose-400">{data.currentProduction.uncensoredHealth}</span>，
          本次已登录实证 <code>wcf.coderapi.vip</code> 同类无审查 <code>doubao-seedream-5.5-nsfw</code> 仅 <b>¥0.12/次</b>（支付宝 ¥1 起充，降本 76%）。
        </div>
      </div>

      {/* View Tabs */}
      <div className="flex flex-wrap gap-2">
        {(["工作台", "登录实证与排雷", "现网主备与试充单"] as const).map((t) => (
          <button
            key={t}
            aria-pressed={view === t}
            onClick={() => setView(t)}
            className="rounded-lg border px-4 py-2 text-sm aria-pressed:bg-blue-600 aria-pressed:text-white"
          >
            {t}
          </button>
        ))}
      </div>

      {view === "工作台" && (
        <section className="space-y-3">
          {/* Volume & Batch Export Toolbar */}
          <div className="flex flex-wrap items-center justify-between gap-3 rounded-xl border p-3 text-xs">
            <div className="flex flex-wrap items-center gap-3">
              <label className="font-medium">
                月预计生图量（张）：{" "}
                <input
                  type="number"
                  min="0"
                  value={monthlyImagesInput}
                  onChange={(e) => setMonthlyImagesInput(e.target.value)}
                  className="w-28 rounded border bg-transparent px-2 py-1 tabular-nums"
                />
              </label>
              <span>
                火山官方常规档基准月费：<b>¥{(monthlyImages * data.officialBaseline.t2iRegularCny).toFixed(0)}</b> · 现网 SuSu 无审查基准：
                <b>¥{(monthlyImages * data.currentProduction.uncensoredBuyCny).toFixed(0)}</b>
              </span>
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <span>已勾选试充候选：<b>{chosenRows.length}</b> 家</span>
              <button className={btnCls} disabled={!chosenRows.length} onClick={exportInquiries}>
                下载询价草稿 ({chosenRows.length})
              </button>
              <button className={btnCls} disabled={!chosenRows.length} onClick={exportPilotCsv}>
                导出 Gate 2 三单对账表.csv
              </button>
            </div>
          </div>

          {/* Filter Chips & Search */}
          <div className="flex flex-wrap items-center gap-2">
            {FILTERS.map((f) => (
              <button
                key={f}
                aria-pressed={filter === f}
                onClick={() => {
                  setFilter(f);
                  setPage(0);
                }}
                className="rounded border px-3 py-1.5 text-xs aria-pressed:border-blue-500 aria-pressed:font-semibold aria-pressed:text-blue-600"
              >
                {f}
              </button>
            ))}
            <input
              value={query}
              onChange={(e) => {
                setQuery(e.target.value);
                setPage(0);
              }}
              placeholder="搜索域名、分组、型号、支付宝/微信、QQ群..."
              className="min-w-56 flex-1 rounded border bg-transparent px-3 py-1.5 text-xs"
            />
          </div>

          <div className="flex items-center justify-between text-xs">
            <span>
              命中 <b>{filtered.length}</b> 条 · 第 {page + 1} / {Math.max(1, Math.ceil(filtered.length / 20))} 页
            </span>
            <div className="flex gap-2">
              <button className={btnCls} disabled={page === 0} onClick={() => setPage((p) => p - 1)}>
                上一页
              </button>
              <button
                className={btnCls}
                disabled={(page + 1) * 20 >= filtered.length}
                onClick={() => setPage((p) => p + 1)}
              >
                下一页
              </button>
            </div>
          </div>

          {/* Main Candidates Table */}
          <div className="overflow-auto rounded-xl border">
            <table className="w-full min-w-[1040px] text-left text-xs leading-5 [&_td]:p-3 [&_th]:p-3">
              <thead>
                <tr className="border-b bg-slate-50 dark:bg-slate-900">
                  <th className="w-8">选</th>
                  <th>供应商 / 赛道与阶段</th>
                  <th>实算单价 · 分组与型号</th>
                  <th>月成本测算 ({monthlyImages.toLocaleString()} 张)</th>
                  <th>登录态汇率 & 充值条件</th>
                  <th>稳定性 · 规模信号</th>
                  <th>商务联系 & 快捷操作</th>
                </tr>
              </thead>
              <tbody>
                {filtered.slice(page * 20, page * 20 + 20).map((r) => {
                  const estMonthly = r.kind === "call" && r.callCny != null ? r.callCny * monthlyImages : null;
                  const baseMonthly =
                    (r.track === "uncensored" ? data.currentProduction.uncensoredBuyCny : data.officialBaseline.t2iRegularCny) *
                    monthlyImages;
                  const savedMonthly = estMonthly != null ? baseMonthly - estMonthly : null;

                  return (
                    <tr
                      key={`${r.track}-${r.domain}`}
                      className={`border-t align-top ${r.modelMissingPostLogin ? "opacity-55 bg-rose-50/40 dark:bg-rose-950/20" : ""}`}
                    >
                      <td>
                        <input
                          type="checkbox"
                          disabled={r.modelMissingPostLogin}
                          checked={selected.includes(r.domain)}
                          onChange={() => toggleSelect(r.domain)}
                        />
                      </td>
                      <td>
                        <div className="flex items-center gap-1.5">
                          <a
                            href={`/site/${r.domain}`}
                            className="text-sm font-bold text-blue-600 hover:underline dark:text-blue-300"
                          >
                            {r.domain}
                          </a>
                          <span
                            className={`rounded px-1.5 py-0.5 text-[11px] font-medium ${
                              r.track === "uncensored"
                                ? "bg-purple-100 text-purple-800 dark:bg-purple-950 dark:text-purple-200"
                                : "bg-emerald-100 text-emerald-800 dark:bg-emerald-950 dark:text-emerald-200"
                            }`}
                          >
                            {r.track === "uncensored" ? "无审查" : "标准/Dola"}
                          </span>
                        </div>
                        <div className="mt-0.5 font-medium">{r.tier} · SOP #{r.rank}</div>
                        {r.clusterId && <div className="opacity-70">同源簇：{r.clusterId}</div>}
                        {r.modelMissingPostLogin && (
                          <div className="font-semibold text-rose-600">⚠️ 登录后实测该型号已下架</div>
                        )}
                      </td>

                      <td className="tabular-nums">
                        {r.kind === "call" && r.callCny != null ? (
                          <strong className="text-sm">¥{r.callCny.toFixed(4)} / 张</strong>
                        ) : (
                          <strong className="text-sm">
                            ¥{r.inCny}/{r.outCny} /M
                          </strong>
                        )}
                        <div>分组：<code>{r.group}</code></div>
                        <div className="opacity-75">型号：<code>{r.rawModel}</code></div>
                        {r.discountPct != null && (
                          <div className="text-emerald-700 dark:text-emerald-300">
                            较基准省 {r.discountPct}%
                          </div>
                        )}
                      </td>

                      <td className="tabular-nums">
                        {estMonthly != null ? (
                          <>
                            <strong className="text-sm">¥{estMonthly.toFixed(0)} / 月</strong>
                            {savedMonthly != null && savedMonthly > 0 && (
                              <div className="text-emerald-700 dark:text-emerald-300">
                                月省 ¥{savedMonthly.toFixed(0)}
                              </div>
                            )}
                          </>
                        ) : (
                          <span>按 Token 另计</span>
                        )}
                      </td>

                      <td>
                        <div className="font-semibold">
                          {r.loggedIn ? (
                            <span className="text-emerald-700 dark:text-emerald-300">
                              ✅ 已登录 ({r.walletRate ?? 1}:1 RMB)
                            </span>
                          ) : (
                            <span>{r.rateGrade} · 待登录核</span>
                          )}
                        </div>
                        <div>
                          起充：{r.minTopupCny != null ? `¥${r.minTopupCny}` : "待核"} · {r.payMethods}
                        </div>
                        <div>
                          测试 Key：{r.testKeyReady ? `✅ 已建 (${r.testKeyGroup})` : `门槛 ${r.onboardingGate || "EMAIL"}`}
                        </div>
                        {r.shotsCaptured > 0 && <div className="opacity-75">实景截图：{r.shotsCaptured}/4 张</div>}
                      </td>

                      <td className="tabular-nums">
                        <div>
                          30d 在线：<b>{r.uptime30d != null ? `${r.uptime30d}%` : "—"}</b>
                          {r.medianMs != null ? ` · ${r.medianMs}ms` : ""}
                        </div>
                        <div>
                          域龄：{r.domainAgeDays != null ? `${r.domainAgeDays} 天` : "—"} · 模型数：{r.modelCount ?? "—"}
                        </div>
                        {r.trafficRank != null && <div>Tranco #{r.trafficRank.toLocaleString()}</div>}
                      </td>

                      <td className="space-y-1.5">
                        <div className="font-medium break-words">{r.contact || "站内工单 / 公告核查"}</div>
                        <div className="flex flex-wrap gap-2">
                          <a className="text-blue-600 underline" href={r.loginUrl} target="_blank" rel="noreferrer">
                            登录 <ArrowUpRight className="inline size-3" />
                          </a>
                          <a className="text-blue-600 underline" href={r.topupUrl} target="_blank" rel="noreferrer">
                            充值 <ArrowUpRight className="inline size-3" />
                          </a>
                          <a className="text-blue-600 underline" href={r.pricingUrl} target="_blank" rel="noreferrer">
                            模型广场 <ArrowUpRight className="inline size-3" />
                          </a>
                        </div>
                        {!r.modelMissingPostLogin && (
                          <details>
                            <summary className="cursor-pointer text-blue-600">复制询价草稿</summary>
                            <textarea
                              readOnly
                              rows={4}
                              aria-label={`${r.domain} 询价草稿`}
                              className="mt-1 w-full rounded border bg-transparent p-1.5 text-[11px]"
                              value={buildInquiryDraft(r, monthlyImages || 30000)}
                              onFocus={(e) => e.target.select()}
                            />
                            <button
                              className={btnCls}
                              onClick={async () => {
                                try {
                                  await navigator.clipboard.writeText(buildInquiryDraft(r, monthlyImages || 30000));
                                  setCopiedDomain(r.domain);
                                } catch {
                                  setCopiedDomain(`manual-${r.domain}`);
                                }
                              }}
                            >
                              {copiedDomain === r.domain ? "已复制" : "一键复制"}
                            </button>
                          </details>
                        )}
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        </section>
      )}

      {view === "登录实证与排雷" && (
        <section className="space-y-4">
          <div className="rounded-xl border p-4 space-y-3">
            <h2 className="text-base font-bold">一、Stage 2.5 已登录实证供应商（真实钱包汇率 + 组内实价）</h2>
            <div className="overflow-auto">
              <table className="w-full min-w-[760px] text-left text-xs tabular-nums [&_td]:p-2.5 [&_th]:p-2.5">
                <thead>
                  <tr className="border-b bg-slate-50 dark:bg-slate-900">
                    <th>域名</th>
                    <th>赛道</th>
                    <th>登录态实证单价</th>
                    <th>目标分组 & 原始型号</th>
                    <th>钱包实测兑率 & 支付</th>
                    <th>隔离测试 Key 状态</th>
                    <th>实证说明</th>
                  </tr>
                </thead>
                <tbody>
                  {data.rows
                    .filter((r) => r.loggedIn)
                    .map((r) => (
                      <tr key={`ev-${r.track}-${r.domain}`} className="border-t">
                        <td className="font-bold">{r.domain}</td>
                        <td>{r.track === "uncensored" ? "无审查" : "标准/Dola"}</td>
                        <td className="font-bold">
                          {r.modelMissingPostLogin
                            ? "已下架"
                            : r.callCny != null
                              ? `¥${r.callCny.toFixed(4)} / 次`
                              : "—"}
                        </td>
                        <td>
                          <code>{r.group}</code> · <code>{r.rawModel}</code>
                        </td>
                        <td>
                          ¥{r.walletRate ?? 1.0}/$ · 起充 ¥{r.minTopupCny ?? 1} ({r.payMethods})
                        </td>
                        <td>{r.testKeyReady ? `✅ proc-v12-probe (${r.testKeyGroup})` : "待补 Key"}</td>
                        <td className="max-w-xs">{r.verifiedNote || "登录态已核"}</td>
                      </tr>
                    ))}
                </tbody>
              </table>
            </div>
          </div>

          <div className="rounded-xl border border-rose-300/70 p-4 space-y-2">
            <h2 className="text-base font-bold text-rose-700 dark:text-rose-300">
              二、本次 SOP 拦截的典型价格/目录陷阱（禁止直接盲充）
            </h2>
            {data.traps.map((t) => (
              <div key={t.domain} className="rounded-lg border p-3 text-xs leading-6">
                <div>
                  <strong>{t.domain}</strong> · 表面报价：<code>{t.surfaceQuote}</code>
                </div>
                <div>核查结论：{t.realFinding}</div>
                <div className="font-semibold text-rose-700 dark:text-rose-300">处置：{t.action}</div>
              </div>
            ))}
          </div>
        </section>
      )}

      {view === "现网主备与试充单" && (
        <section className="grid gap-4 lg:grid-cols-2">
          <div className="rounded-xl border p-4 space-y-2 text-xs leading-6">
            <h2 className="text-base font-bold">赛道 A：无审查图片（立即救援 `#162 SuSu` 503 故障）</h2>
            <p>
              现网 <code>#162 SuSu-无审查图片</code>（<code>susu.wiki</code>）进货价 <b>¥0.50/次</b>、售价 <b>¥0.60/次</b>，近 24h{" "}
              <code>0/75</code> 全部 503。
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <b>主推试充 #1：<code>wcf.coderapi.vip</code></b>（已登录实证 1:1 人民币、支付宝 ¥1 起充，<code>图片模型-doubao-seedream</code> 组{" "}
                <code>doubao-seedream-5.5-nsfw</code> <b>¥0.12/次</b>，隔离测试 Key <code>proc-v12-probe</code> 已就绪）。
              </li>
              <li>
                <b>异构备选 #2：<code>myvigna.top</code></b>（1:1 人民币，<code>seedream-5.5（无限制版）</code> <b>¥0.23/次</b>，较 SuSu 仍省 54%）。
              </li>
              <li>
                <b>试充预算与验收</b>：Gate 2 单站先充 <b>¥5–¥10</b>，实测出图 JPEG/PNG 完整性、无审查放行率与逐笔扣费（0.12 元 = 60,000 额度），通过后挂载至{" "}
                <code>无审查图片</code> 组作为最高优先级主线。
              </li>
            </ul>
          </div>

          <div className="rounded-xl border p-4 space-y-2 text-xs leading-6">
            <h2 className="text-base font-bold">赛道 B：标准版 `seedream-5.5`（上新至 `图片通用` / `default`）</h2>
            <p>
              对标火山方舟官方常规档 <b>¥0.13/张</b>（高清 <b>¥0.23/张</b>），建议本站公开零售定价 <b>¥0.12–¥0.15/张</b>（计费表达式{" "}
              <code>tier("image", fixed(0.13)) * image_count</code>），按三异构主备编排：
            </p>
            <ul className="list-disc pl-5 space-y-1">
              <li>
                <b>低价主供候选</b>：<code>2api.988236.xyz</code>（<b>¥0.0508/次</b>，稳定组 <b>¥0.0711/次</b>）、<code>zhiqiapi.com</code>（<b>¥0.036/次</b>）、<code>suanliai.top</code>（<b>¥0.080/次</b>）。
              </li>
              <li>
                <b>已登录实证稳态热备</b>：<code>shendun.vip</code>（已登录核实 <b>¥0.10/次</b>）、<code>botcf.com</code>（已登录核实海外 Dola 满血{" "}
                <b>¥0.1199/次</b>，支付宝/微信 ¥1 起充，测试 Key 已就绪）、<code>direct-api.cangyuansuanli.cn</code>（常规 <b>¥0.09/张</b>、4K{" "}
                <b>¥0.13/张</b>）。
              </li>
              <li>
                <b>Gate 2 试充门禁</b>：每站试充不超过 <b>¥10–¥20</b>，必须同时核验文生图、图生图（edit）、实际返回图片宽高像素及 Bill X-Ray 三单漂移{" "}
                <code>&lt;= 15%</code> 后再上线生产路由。
              </li>
            </ul>
          </div>
        </section>
      )}
    </div>
  );
}
