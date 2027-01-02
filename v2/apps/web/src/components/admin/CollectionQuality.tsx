import { useId, useState } from "react";
import { Badge } from "../ui/badge";
import { Button } from "../ui/button";

export type Metric = {
  value: number;
  unit: string;
  target: string;
  status: string;
  numerator?: number;
  denominator?: number;
};

const indicators = [
  {
    key: "gate1_iframe_coverage_t01",
    name: "页面嵌入策略已知率",
    basis: "已查明网页是否允许 iframe 嵌入的站点占比。",
    action: "优先复查嵌入策略未知的站点，记录其响应头。",
  },
  {
    key: "gate3_rate_verified_coverage_t01",
    name: "汇率核实覆盖率",
    basis: "额度兑换汇率经核实或获多个来源佐证的站点占比。",
    action: "优先核实仅有单一来源的汇率，对照充值页和计价说明。",
  },
  {
    key: "gate6_topup_known_coverage_t01",
    name: "最低充值额已知率",
    basis: "已取得人民币最低充值额的站点占比。",
    action: "补查充值页的最低档位，并留存金额、币种和来源。",
  },
  {
    key: "freshness_stale_pct",
    name: "报价过期率",
    basis: "报价采集超过 72 小时，或缺少有效采集时间的站点占比。",
    action: "先更新长期未采集的报价，再补齐采集时间。",
  },
  {
    key: "rate_conflict_pct",
    name: "汇率冲突率",
    basis: "美元额度汇率存在冲突或仍待裁决的站点占比。",
    action: "逐站对照争议来源，记录裁决依据和适用的兑换口径。",
  },
  {
    key: "verified_pool_count",
    name: "已验证站点数",
    basis: "统计全站已验证状态。状态表为空时，取快照中未标记风险的 L2+、L4+ 站点。",
    action: "复核已补齐证据的候选站，更新其验证状态。",
  },
  {
    key: "shots_coverage_t01",
    name: "截图留证覆盖率",
    basis: "至少留存一张页面截图的站点占比。",
    action: "优先给缺图的重点站补采截图，并核对截图索引。",
  },
] as const;

const states = {
  breach: { label: "失守", variant: "destructive" },
  warn: { label: "警告", variant: "warning" },
  pass: { label: "达标", variant: "success" },
  missing: { label: "缺失", variant: "secondary" },
} as const;

type Status = keyof typeof states;
const filters = ["all", "breach", "warn", "pass", "missing"] as const;
type Filter = (typeof filters)[number];

const numbers = new Intl.NumberFormat("zh-CN", { maximumFractionDigits: 2 });
const dates = new Intl.DateTimeFormat("zh-CN", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit",
  hour: "2-digit", minute: "2-digit", hour12: false,
});

function isCount(value: unknown): value is number {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 0;
}

function describeReading(metric: Metric | undefined, countOnly: boolean) {
  const { value, unit, numerator, denominator }: Partial<Metric> = metric ?? {};
  const validValue = typeof value === "number" && Number.isFinite(value) &&
    (countOnly ? unit === "stations" && isCount(value) : unit === "%" && value >= 0 && value <= 100);
  const validSample = countOnly ||
    (isCount(numerator) && isCount(denominator) && denominator > 0 && numerator <= denominator);
  let target = typeof metric?.target === "string"
    ? metric.target.trim().replace(/^>=/, "≥").replace(/^<=/, "≤")
    : "";
  if (countOnly && /\d$/.test(target)) target += " 站";

  const reported = metric?.status;
  let status: Status = "missing";
  if (validValue && validSample && target && (reported === "pass" || reported === "warn" || reported === "breach")) {
    status = reported;
  }

  let current = "未报告";
  if (!countOnly && denominator === 0) {
    current = "暂无样本";
  } else if (validValue && validSample) {
    current = numbers.format(value) + (countOnly ? " 站" : "%");
  } else if (validValue) {
    current = "样本待补";
  }

  const sample = countOnly ? "全站计数，分母不适用"
    : `${isCount(numerator) ? numbers.format(numerator) : "—"} / ${isCount(denominator) ? numbers.format(denominator) : "—"} 站`;
  return { status, current, sample, target: target || "未报告" };
}

export function CollectionQuality({ slos, generatedAt }: { slos: Record<string, Metric>; generatedAt: string | null }) {
  const [filter, setFilter] = useState<Filter>("all");
  const sectionId = useId();
  const listId = `${sectionId}-metrics`;
  const rows = indicators.map((indicator) => ({
    ...indicator,
    ...describeReading(slos?.[indicator.key], indicator.key === "verified_pool_count"),
  }));
  const counts = { all: rows.length, breach: 0, warn: 0, pass: 0, missing: 0 };
  for (const row of rows) counts[row.status]++;
  const timestamp = generatedAt ? Date.parse(generatedAt) : NaN;

  return (
    <section aria-labelledby={sectionId} className="min-w-0 overflow-hidden rounded-xl border border-border bg-card text-card-foreground">
      <header className="space-y-3 p-4 sm:px-5">
        <div className="flex flex-wrap items-baseline justify-between gap-x-4 gap-y-1">
          <h2 id={sectionId} className="text-base font-semibold">采集质量评估</h2>
          <span className="text-xs text-muted-foreground">
            {Number.isFinite(timestamp) ? (
              <>报告时间 <time dateTime={generatedAt ?? undefined}>{dates.format(timestamp)}</time>（北京时间）</>
            ) : "报告时间待补"}
          </span>
        </div>
        <p className="text-xs leading-5 text-muted-foreground">
          六项比例以重点站点（T0 + T1，最多 1,000 站）为样本，按「符合条件的站点数 / 样本站点数」展示。已验证站点数单独统计全站。
        </p>
        <div role="group" aria-label="按质量状态筛选" className="flex flex-wrap gap-1.5">
          {filters.map((item) => (
            <Button
              key={item}
              type="button"
              size="xs"
              variant={item === filter ? "primary" : "outline"}
              aria-pressed={item === filter}
              aria-controls={listId}
              onClick={() => setFilter(item)}
              className="min-h-8 gap-1.5 motion-safe:transition-[color,background-color,transform] motion-safe:active:scale-[0.98] motion-reduce:transition-none"
            >
              {item === "all" ? "全部" : states[item].label} <span className="tnum">{counts[item]}</span>
            </Button>
          ))}
        </div>
        <p role="status" className="sr-only">当前显示 {counts[filter]} 项指标</p>
      </header>
      <ul id={listId} aria-label="采集质量指标">
        {rows.map((row) => {
          const visible = filter === "all" || filter === row.status;
          return (
            <li
              key={row.key}
              aria-hidden={!visible}
              className={`grid motion-safe:transition-[grid-template-rows,opacity,visibility] motion-safe:duration-200 ${visible ? "visible grid-rows-[1fr] opacity-100" : "invisible grid-rows-[0fr] opacity-0"}`}
            >
              <div className="min-h-0 overflow-hidden">
                <div className="grid items-start gap-x-5 gap-y-1.5 border-t border-border px-4 py-3 sm:px-5 md:grid-cols-[minmax(0,1.3fr)_minmax(7rem,.6fr)_minmax(0,1fr)]">
                  <div>
                    <div className="flex flex-wrap items-center gap-2">
                      <h3 className="text-sm font-semibold">{row.name}</h3>
                      <Badge variant={states[row.status].variant}>{states[row.status].label}</Badge>
                    </div>
                    <p className="mt-1 text-xs leading-5 text-muted-foreground">{row.basis}</p>
                  </div>
                  <div className="flex flex-wrap items-baseline gap-x-2 md:block">
                    <strong className="tnum text-sm font-semibold"><span className="sr-only">当前值 </span>{row.current}</strong>
                    <p className="tnum text-xs leading-5 text-muted-foreground">{row.sample}</p>
                  </div>
                  <div className="text-xs leading-5">
                    <p className="tnum font-medium">目标 {row.target}</p>
                    <p className="text-muted-foreground"><span className="sr-only">改进建议 </span>{row.action}</p>
                  </div>
                </div>
              </div>
            </li>
          );
        })}
      </ul>
      {counts[filter] === 0 && filter !== "all" && (
        <div className="flex flex-wrap items-center gap-3 border-t border-border px-4 py-3 text-sm text-muted-foreground sm:px-5">
          当前没有「{states[filter].label}」指标
          <Button type="button" variant="outline" size="xs" onClick={() => setFilter("all")}>查看全部</Button>
        </div>
      )}
    </section>
  );
}
