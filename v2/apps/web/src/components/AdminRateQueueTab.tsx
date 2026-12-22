import { useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  CheckCircle2,
  ExternalLink,
  Flame,
  RefreshCw,
  Search,
  Trash2,
  Zap,
} from "lucide-react";
import { formatRelativeTime } from "@relay/shared";
import {
  deleteAdminRateOverride,
  fetchAdminRateQueue,
  upsertAdminRateOverride,
  type AdminRateQueueItem,
} from "../lib/api";
import { appStore } from "../lib/store";

const QUICK_RATES = [1, 1.2, 1.5, 2, 7.2, 7.3];

type Evidence = {
  grade: "L-B" | "L-A";
  evidenceRef: string;
  rechargeOrderRef: string;
  paidAmountCny: string;
  creditedUsd: string;
};

const EMPTY_EVIDENCE: Evidence = {
  grade: "L-B",
  evidenceRef: "",
  rechargeOrderRef: "",
  paidAmountCny: "",
  creditedUsd: "",
};

const FORBIDDEN_ORDER_PREFIX_RE =
  /^(?:intel-shot|shot|screenshot|proc|procurement|stage|crowd|consensus|manual|quote|estimate|est)\s*[:_-]/i;
const PLACEHOLDER_ORDER_REFS = new Set([
  "ok",
  "okay",
  "yes",
  "true",
  "test",
  "testing",
  "manual",
  "confirmed",
  "confirm",
  "verified",
  "none",
  "null",
  "n/a",
  "na",
  "placeholder",
  "todo",
  "tbd",
  "admin",
  "screenshot",
  "temp",
  "fake",
  "dummy",
  "sample",
]);

function getEvidenceValidationError(ev: Evidence, rateCny?: number | null): string | null {
  if (ev.grade === "L-B") {
    const refLen = ev.evidenceRef.trim().length;
    if (refLen > 0 && refLen < 3) return "备注凭证至少 3 个字符或留空";
    return null;
  }
  const orderRef = ev.rechargeOrderRef.trim();
  if (orderRef.length < 6) return "请填至少 6 位实充流水或凭证编号";
  if (
    FORBIDDEN_ORDER_PREFIX_RE.test(orderRef) ||
    PLACEHOLDER_ORDER_REFS.has(orderRef.toLowerCase()) ||
    /^([a-z0-9])\1+$/i.test(orderRef)
  ) {
    return "请填写可回读的实充流水号，勿用占位词或截图编号";
  }
  const paid = Number(ev.paidAmountCny);
  const credited = Number(ev.creditedUsd);
  if (!Number.isFinite(paid) || paid <= 0) return "请填写大于 0 的实付金额";
  if (!Number.isFinite(credited) || credited <= 0) return "请填写大于 0 的到账额度";
  const computed = paid / credited;
  if (!Number.isFinite(computed) || computed < 0.05 || computed > 20) {
    return "折算汇率超出合理范围（0.05~20）";
  }
  if (rateCny != null && Number.isFinite(rateCny) && rateCny > 0) {
    if (Math.abs(computed - rateCny) / rateCny > 0.050001) {
      return `折算 ¥${computed.toFixed(2)}/$1 与所填汇率偏差超 5%`;
    }
  }
  return null;
}

function invalidEvidence(ev: Evidence, rateCny?: number | null): boolean {
  return getEvidenceValidationError(ev, rateCny) !== null;
}

function EvidenceFields({
  value,
  rateCny,
  onChange,
}: {
  value: Evidence;
  rateCny?: number | null;
  onChange: (next: Evidence) => void;
}) {
  const fieldClass =
    "rounded border border-slate-200 bg-transparent px-2 py-1 text-xs text-slate-800 placeholder:text-slate-400 focus:border-slate-400 focus:outline-none dark:border-slate-700 dark:text-slate-100";
  const isLa = value.grade === "L-A";
  const paidNum = Number(value.paidAmountCny);
  const creditedNum = Number(value.creditedUsd);
  const computedRate =
    isLa && Number.isFinite(paidNum) && paidNum > 0 && Number.isFinite(creditedNum) && creditedNum > 0
      ? paidNum / creditedNum
      : null;
  const err = getEvidenceValidationError(value, rateCny);

  return (
    <>
      <select
        aria-label="核验等级"
        value={value.grade}
        onChange={(e) => onChange({ ...value, grade: e.target.value === "L-A" ? "L-A" : "L-B" })}
        className={fieldClass}
      >
        <option value="L-B">L-B 人工/截图</option>
        <option value="L-A">L-A 实充核验</option>
      </select>
      {isLa ? (
        <>
          <input
            aria-label="实充流水/凭证编号"
            value={value.rechargeOrderRef}
            required
            maxLength={120}
            aria-invalid={err !== null}
            onChange={(e) => onChange({ ...value, rechargeOrderRef: e.target.value })}
            placeholder="实充流水/凭证编号"
            className={`w-44 ${fieldClass}`}
          />
          <input
            aria-label="实付金额 (¥)"
            type="number"
            step="0.01"
            min="0.01"
            required
            value={value.paidAmountCny}
            onChange={(e) => onChange({ ...value, paidAmountCny: e.target.value })}
            placeholder="实付金额 (¥)"
            className={`w-28 ${fieldClass}`}
          />
          <input
            aria-label="到账额度 ($)"
            type="number"
            step="0.01"
            min="0.01"
            required
            value={value.creditedUsd}
            onChange={(e) => onChange({ ...value, creditedUsd: e.target.value })}
            placeholder="到账额度 ($)"
            className={`w-28 ${fieldClass}`}
          />
          {computedRate !== null && !err && (
            <span className="font-mono text-[11px] text-emerald-700 dark:text-emerald-300">
              折算 ¥{computedRate.toFixed(2)}/$1
            </span>
          )}
        </>
      ) : (
        <input
          aria-label="凭证编号或情报 ID"
          value={value.evidenceRef}
          maxLength={120}
          aria-invalid={err !== null}
          onChange={(e) => onChange({ ...value, evidenceRef: e.target.value })}
          placeholder="参考编号（选填）"
          className={`w-36 ${fieldClass}`}
        />
      )}
      {err && <span className="text-[11px] text-amber-700 dark:text-amber-300">{err}</span>}
    </>
  );
}

const FLAG_META: Record<string, { label: string; cls: string }> = {
  USD_FX_CONFLICT: {
    label: "美元/汇率冲突",
    cls: "bg-rose-50 text-rose-700 ring-rose-200 dark:bg-rose-950/50 dark:text-rose-300 dark:ring-rose-800",
  },
  SUSPECTED_DEFAULT_73: {
    label: "疑似默认 7.3",
    cls: "bg-amber-50 text-amber-800 ring-amber-200 dark:bg-amber-950/50 dark:text-amber-300 dark:ring-amber-800",
  },
  AMBIGUOUS_73: {
    label: "7.3 存疑待验",
    cls: "bg-orange-50 text-orange-800 ring-orange-200 dark:bg-orange-950/50 dark:text-orange-300 dark:ring-orange-800",
  },
  NULL_RATE: {
    label: "系数未知",
    cls: "bg-slate-100 text-slate-600 ring-slate-200 dark:bg-slate-800 dark:text-slate-300 dark:ring-slate-700",
  },
};

export function AdminRateQueueTab({ secret }: { secret: string }) {
  const qc = useQueryClient();
  const [search, setSearch] = useState("");
  const [flagFilter, setFlagFilter] = useState("");
  const [draftRates, setDraftRates] = useState<Record<string, string>>({});
  const [draftMinTopups, setDraftMinTopups] = useState<Record<string, string>>({});
  const [draftNotes, setDraftNotes] = useState<Record<string, string>>({});
  const [draftEvidence, setDraftEvidence] = useState<Record<string, Evidence>>({});
  const [manualEvidence, setManualEvidence] = useState(EMPTY_EVIDENCE);
  const [manualDomain, setManualDomain] = useState("");
  const [manualRate, setManualRate] = useState("1");
  const [manualMinTopup, setManualMinTopup] = useState("");
  const [manualNote, setManualNote] = useState("");
  const [toast, setToast] = useState<{ kind: "ok" | "err"; text: string } | null>(null);

  const { data, isLoading, isFetching, refetch } = useQuery({
    queryKey: ["admin-rate-queue", search, flagFilter],
    queryFn: () =>
      fetchAdminRateQueue(secret, {
        q: search.trim() || undefined,
        flag: flagFilter || undefined,
        limit: 80,
      }),
    enabled: Boolean(secret),
    staleTime: 15_000,
  });

  const invalidateAll = () => {
    qc.invalidateQueries({ queryKey: ["admin-rate-queue"] });
    qc.invalidateQueries({ queryKey: ["market"] });
    qc.invalidateQueries({ queryKey: ["leaderboard"] });
    qc.invalidateQueries({ queryKey: ["site-detail"] });
    qc.invalidateQueries({ queryKey: ["model-detail"] });
  };

  const upsertMut = useMutation({
    mutationFn: (p: Evidence & { domain: string; rateCny: number; minTopupCny?: number | null; note?: string }) => {
      const payload =
        p.grade === "L-A"
          ? {
              rateCny: p.rateCny,
              minTopupCny: p.minTopupCny ?? null,
              note: p.note,
              grade: "L-A" as const,
              evidenceRef: p.rechargeOrderRef.trim(),
              paidEvidence: {
                rechargeOrderRef: p.rechargeOrderRef.trim(),
                paidAmountCny: Number(p.paidAmountCny),
                creditedUsd: Number(p.creditedUsd),
                currency: "CNY",
                walletScope: "exact_domain" as const,
              },
            }
          : {
              rateCny: p.rateCny,
              minTopupCny: p.minTopupCny ?? null,
              note: p.note,
              grade: "L-B" as const,
              evidenceRef: p.evidenceRef.trim(),
            };
      return upsertAdminRateOverride(
        secret,
        p.domain,
        payload as Parameters<typeof upsertAdminRateOverride>[2],
      );
    },
    onSuccess: (res) => {
      setToast({
        kind: "ok",
        text: `已保存 ${res.domain} 汇率 ¥${res.override.rateCny}=$1（${res.override.grade}）`,
      });
      invalidateAll();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "写入失败" });
    },
  });

  const deleteMut = useMutation({
    mutationFn: (domain: string) => deleteAdminRateOverride(secret, domain),
    onSuccess: (res) => {
      setToast({ kind: "ok", text: `已撤销 ${res.domain} 的实时汇率覆盖` });
      invalidateAll();
    },
    onError: (e: unknown) => {
      setToast({ kind: "err", text: e instanceof Error ? e.message : "撤销失败" });
    },
  });

  const submitRow = (item: AdminRateQueueItem, overrideRate?: number) => {
    const evidence = draftEvidence[item.domain] ?? EMPTY_EVIDENCE;
    const rawRate = overrideRate != null ? String(overrideRate) : (draftRates[item.domain] ?? "").trim();
    const rateVal = Number(rawRate);
    if (!Number.isFinite(rateVal) || rateVal < 0.05 || rateVal > 20) {
      setToast({ kind: "err", text: `请输入合法汇率（0.05 ~ 20 元/$1），当前：${rawRate || "空"}` });
      return;
    }
    const err = getEvidenceValidationError(evidence, rateVal);
    if (err) {
      setToast({ kind: "err", text: err });
      return;
    }
    const rawMin = (draftMinTopups[item.domain] ?? "").trim();
    const minVal = rawMin ? Number(rawMin) : null;
    upsertMut.mutate({
      ...evidence,
      domain: item.domain,
      rateCny: rateVal,
      minTopupCny: minVal && Number.isFinite(minVal) && minVal > 0 ? minVal : null,
      note:
        (draftNotes[item.domain] ?? "").trim() ||
        (evidence.grade === "L-A" ? `实充核验 ¥${rateVal}=$1` : `人工核定 ¥${rateVal}=$1`),
    });
  };

  const summary = data?.summary;
  const queue = data?.queue ?? [];
  const overrides = data?.overrides ?? [];

  return (
    <div className="space-y-4">
      {/* KPI Summary Strip */}
      <div className="grid grid-cols-1 gap-3 sm:grid-cols-3">
        <div className="rounded-2xl border border-amber-200/80 bg-amber-50/70 p-4 dark:border-amber-900/60 dark:bg-amber-950/30">
          <div className="flex items-center gap-1.5 text-xs font-bold text-amber-800 dark:text-amber-300">
            <Flame className="h-4 w-4" /> 旗舰 Top 30 剩余待核
          </div>
          <div className="mt-1 text-2xl font-black text-amber-900 dark:text-amber-100">
            {summary?.flagshipTop30Pending ?? "—"} <span className="text-xs font-semibold">家</span>
          </div>
          <p className="mt-0.5 text-[11px] text-amber-700/90 dark:text-amber-300/80">
            点行内「开窗免充核验」查看充值页，选择等级并填写对应凭证
          </p>
        </div>

        <div className="rounded-2xl border border-slate-200 bg-white p-4 dark:border-slate-800 dark:bg-slate-900">
          <div className="text-xs font-bold text-slate-600 dark:text-slate-400">Top 1,000 剩余待核</div>
          <div className="mt-1 text-2xl font-black text-slate-900 dark:text-slate-100">
            {summary?.top1000Pending ?? "—"} <span className="text-xs font-semibold">家</span>
          </div>
          <p className="mt-0.5 text-[11px] text-slate-500">
            含 USD 冲突、7.3 存疑与系数未知站，按旗舰曝光度自动置顶
          </p>
        </div>

        <div className="rounded-2xl border border-emerald-200/80 bg-emerald-50/70 p-4 dark:border-emerald-900/60 dark:bg-emerald-950/30">
          <div className="flex items-center gap-1.5 text-xs font-bold text-emerald-800 dark:text-emerald-300">
            <CheckCircle2 className="h-4 w-4" /> 已实时生效核实
          </div>
          <div className="mt-1 text-2xl font-black text-emerald-900 dark:text-emerald-100">
            {summary?.liveOverridesCount ?? 0} <span className="text-xs font-semibold">家</span>
          </div>
          <p className="mt-0.5 text-[11px] text-emerald-700/90 dark:text-emerald-300/80">
            写入即刻覆盖排行榜报价与 L-A/L-B 标签，0 D1 读取开销
          </p>
        </div>
      </div>

      {toast && (
        <div
          className={`flex items-center justify-between rounded-xl border px-3.5 py-2.5 text-xs font-semibold ${
            toast.kind === "ok"
              ? "border-emerald-200 bg-emerald-50 text-emerald-800 dark:border-emerald-800 dark:bg-emerald-950/50 dark:text-emerald-200"
              : "border-rose-200 bg-rose-50 text-rose-800 dark:border-rose-800 dark:bg-rose-950/50 dark:text-rose-200"
          }`}
        >
          <span>{toast.text}</span>
          <button type="button" onClick={() => setToast(null)} className="ml-3 opacity-70 hover:opacity-100">
            关闭
          </button>
        </div>
      )}

      {/* Manual Quick Verify Bar */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="text-xs font-bold text-slate-700 dark:text-slate-200">
          手动快速核定任意站点实付汇率（立即生效）
        </div>
        <div className="mt-2.5 flex flex-wrap items-center gap-2">
          <input
            type="text"
            value={manualDomain}
            onChange={(e) => setManualDomain(e.target.value)}
            placeholder="站点域名，如 packyapi.com"
            className="w-48 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <input
            type="number"
            step="0.05"
            min="0.05"
            max="20"
            value={manualRate}
            onChange={(e) => setManualRate(e.target.value)}
            placeholder="实付汇率(元/$1)"
            className="w-32 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <input
            type="number"
            step="1"
            min="1"
            value={manualMinTopup}
            onChange={(e) => setManualMinTopup(e.target.value)}
            placeholder="起充¥(可选)"
            className="w-28 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <input
            type="text"
            value={manualNote}
            onChange={(e) => setManualNote(e.target.value)}
            placeholder="核验说明，如 免费号钱包页实测 ¥1=$1"
            className="min-w-[200px] flex-1 rounded-lg border border-slate-200 bg-slate-50 px-2.5 py-1.5 text-xs dark:border-slate-700 dark:bg-slate-950"
          />
          <EvidenceFields
            value={manualEvidence}
            rateCny={Number.isFinite(Number(manualRate)) && Number(manualRate) > 0 ? Number(manualRate) : null}
            onChange={setManualEvidence}
          />
          <button
            type="button"
            disabled={
              upsertMut.isPending ||
              !manualDomain.trim() ||
              invalidEvidence(
                manualEvidence,
                Number.isFinite(Number(manualRate)) && Number(manualRate) > 0 ? Number(manualRate) : null,
              )
            }
            onClick={() => {
              const r = Number(manualRate);
              if (!Number.isFinite(r) || r < 0.05 || r > 20) {
                setToast({ kind: "err", text: "实付汇率须在 0.05 ~ 20 之间" });
                return;
              }
              const err = getEvidenceValidationError(manualEvidence, r);
              if (err) {
                setToast({ kind: "err", text: err });
                return;
              }
              const m = manualMinTopup.trim() ? Number(manualMinTopup) : null;
              upsertMut.mutate({
                ...manualEvidence,
                domain: manualDomain.trim(),
                rateCny: r,
                minTopupCny: m && Number.isFinite(m) && m > 0 ? m : null,
                note:
                  manualNote.trim() ||
                  (manualEvidence.grade === "L-A" ? `实充核验 ¥${r}=$1` : `人工核定 ¥${r}=$1`),
              });
              setManualDomain("");
              setManualNote("");
              setManualEvidence(EMPTY_EVIDENCE);
            }}
            className="inline-flex items-center gap-1 rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-bold text-white hover:bg-emerald-700 disabled:opacity-50"
          >
            <Zap className="h-3.5 w-3.5" /> 保存并生效
          </button>
        </div>
      </div>

      {/* Priority Unverified Queue */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 p-4 dark:border-slate-800">
          <div className="flex flex-wrap items-center gap-1.5">
            {[
              { id: "", label: "全部待核" },
              { id: "USD_FX_CONFLICT", label: "美元/汇率冲突" },
              { id: "AMBIGUOUS_73", label: "7.3 存疑" },
              { id: "SUSPECTED_DEFAULT_73", label: "疑似默认 7.3" },
              { id: "NULL_RATE", label: "系数未知" },
            ].map((f) => (
              <button
                key={f.id || "all"}
                type="button"
                onClick={() => setFlagFilter(f.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-semibold ${
                  flagFilter === f.id
                    ? "bg-slate-900 text-white dark:bg-blue-600"
                    : "bg-slate-100 text-slate-600 hover:bg-slate-200 dark:bg-slate-800 dark:text-slate-300"
                }`}
              >
                {f.label}
              </button>
            ))}
          </div>
          <div className="flex items-center gap-2">
            <div className="relative">
              <Search className="pointer-events-none absolute left-2.5 top-2 h-3.5 w-3.5 text-slate-400" />
              <input
                type="text"
                value={search}
                onChange={(e) => setSearch(e.target.value)}
                placeholder="搜站点或域名…"
                className="w-44 rounded-lg border border-slate-200 bg-slate-50 py-1.5 pl-8 pr-2.5 text-xs dark:border-slate-700 dark:bg-slate-950"
              />
            </div>
            <button
              type="button"
              onClick={() => refetch()}
              disabled={isFetching}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${isFetching ? "animate-spin" : ""}`} /> 刷新
            </button>
          </div>
        </div>

        <div className="divide-y divide-slate-100 dark:divide-slate-800">
          {isLoading ? (
            <div className="p-8 text-center text-xs text-slate-500">正在加载优先级待核倍率队列…</div>
          ) : queue.length === 0 ? (
            <div className="p-8 text-center text-xs text-emerald-600 font-semibold">
              当前筛选下已无待核站点！
            </div>
          ) : (
            queue.map((item) => {
              const fm = FLAG_META[item.rateFlag] ?? FLAG_META.NULL_RATE!;
              const evidence = draftEvidence[item.domain] ?? EMPTY_EVIDENCE;
              const draftRateNum = Number((draftRates[item.domain] ?? "").trim());
              const validDraftRate = Number.isFinite(draftRateNum) && draftRateNum > 0 ? draftRateNum : null;
              const blockedBase = upsertMut.isPending || invalidEvidence(evidence);
              const blockedCustom = upsertMut.isPending || !validDraftRate || invalidEvidence(evidence, validDraftRate);
              return (
                <div key={item.domain} className="p-3.5 hover:bg-slate-50/70 dark:hover:bg-slate-800/30">
                  <div className="flex flex-wrap items-start justify-between gap-2">
                    <div className="min-w-0 flex-1 space-y-1">
                      <div className="flex flex-wrap items-center gap-1.5">
                        <span className="font-mono text-[11px] font-bold text-slate-400">#{item.rank}</span>
                        <span className="text-sm font-bold text-slate-900 dark:text-slate-100">{item.name}</span>
                        <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                          {item.domain}
                        </code>
                        <span className={`rounded px-1.5 py-0.5 text-[10.5px] font-bold ring-1 ${fm.cls}`}>
                          {fm.label}
                        </span>
                        {item.inFlagshipTop30 && (
                          <span className="inline-flex items-center gap-0.5 rounded bg-purple-50 px-1.5 py-0.5 text-[10.5px] font-bold text-purple-700 ring-1 ring-purple-200 dark:bg-purple-950/60 dark:text-purple-300 dark:ring-purple-800">
                            <Flame className="h-3 w-3" /> 旗舰 Top 30（{item.flagshipTop30Models.length}模型）
                          </span>
                        )}
                        <span className="text-[11px] text-slate-500">
                          接口原报: {item.storedTopupPrice != null ? `¥${item.storedTopupPrice}` : "未知"}
                          {item.rateExtracted != null ? ` · 冲突汇¥${item.rateExtracted}` : ""}
                        </span>
                      </div>
                      {item.flagshipTop30Models.length > 0 && (
                        <div className="flex flex-wrap gap-1">
                          {item.flagshipTop30Models.map((m) => (
                            <span
                              key={m}
                              className="rounded bg-blue-50 px-1.5 py-[1px] font-mono text-[10px] text-blue-700 dark:bg-blue-950/50 dark:text-blue-300"
                            >
                              {m}
                            </span>
                          ))}
                        </div>
                      )}
                      {item.noticeExcerpt && (
                        <p className="line-clamp-1 text-[11px] text-slate-500 dark:text-slate-400">
                          公告：{item.noticeExcerpt}
                        </p>
                      )}
                    </div>

                    <div className="flex shrink-0 items-center gap-1.5">
                      <button
                        type="button"
                        onClick={() => appStore.openMiniBrowser(item.domain, item.name)}
                        className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-2.5 py-1.5 text-[11.5px] font-bold text-white hover:bg-blue-700"
                        title="在站内打开该站，用免费号登录并点右侧「⚡ 免充值读本号」"
                      >
                        <ExternalLink className="h-3 w-3" /> 开窗免充核验
                      </button>
                    </div>
                  </div>

                  {/* Quick Inline Verification Controls */}
                  <div className="mt-2.5 flex flex-wrap items-center gap-1.5">
                    <EvidenceFields
                      value={evidence}
                      rateCny={validDraftRate}
                      onChange={(next) => setDraftEvidence((prev) => ({ ...prev, [item.domain]: next }))}
                    />
                    <span className="text-[11px] font-semibold text-slate-500">秒核实付:</span>
                    {QUICK_RATES.map((r) => (
                      <button
                        key={r}
                        type="button"
                        disabled={blockedBase}
                        onClick={() => submitRow(item, r)}
                        className="rounded-md border border-slate-200 bg-white px-2 py-0.5 text-[11px] font-bold text-slate-700 hover:border-emerald-500 hover:bg-emerald-50 hover:text-emerald-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
                      >
                        ¥{r}=$1
                      </button>
                    ))}
                    <input
                      type="number"
                      step="0.05"
                      min="0.05"
                      max="20"
                      value={draftRates[item.domain] ?? ""}
                      onChange={(e) => setDraftRates((p) => ({ ...p, [item.domain]: e.target.value }))}
                      placeholder="自定义汇率"
                      className="w-24 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="number"
                      step="1"
                      min="1"
                      value={draftMinTopups[item.domain] ?? ""}
                      onChange={(e) => setDraftMinTopups((p) => ({ ...p, [item.domain]: e.target.value }))}
                      placeholder="起充¥"
                      className="w-20 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    />
                    <input
                      type="text"
                      value={draftNotes[item.domain] ?? ""}
                      onChange={(e) => setDraftNotes((p) => ({ ...p, [item.domain]: e.target.value }))}
                      placeholder="备注(可选)"
                      className="w-36 rounded-md border border-slate-200 bg-slate-50 px-2 py-0.5 text-[11px] dark:border-slate-700 dark:bg-slate-950"
                    />
                    <button
                      type="button"
                      disabled={blockedCustom}
                      onClick={() => submitRow(item)}
                      className="rounded-md bg-emerald-600 px-2.5 py-0.5 text-[11px] font-bold text-white hover:bg-emerald-700 disabled:opacity-40"
                    >
                      保存生效
                    </button>
                  </div>
                </div>
              );
            })
          )}
        </div>
      </div>

      {/* Active Live Overrides List */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="border-b border-slate-100 p-4 dark:border-slate-800">
          <h3 className="text-sm font-bold text-slate-900 dark:text-slate-100">
            已实时生效的实测汇率列表（{overrides.length} 家）
          </h3>
        </div>
        {overrides.length === 0 ? (
          <div className="p-6 text-center text-xs text-slate-500">
            暂无实时覆盖记录。在上方点击秒核按钮，或在站内用管理员号点「⚡ 免充值读本号」提交后即刻出现在这里。
          </div>
        ) : (
          <div className="divide-y divide-slate-100 dark:divide-slate-800">
            {overrides.map((ov) => (
              <div key={ov.domain} className="flex flex-wrap items-center justify-between gap-2 px-4 py-2.5 text-xs">
                <div className="flex flex-wrap items-center gap-2">
                  <span className="font-bold text-slate-900 dark:text-slate-100">{ov.name}</span>
                  <code className="rounded bg-slate-100 px-1.5 py-0.5 text-[11px] dark:bg-slate-800">
                    {ov.domain}
                  </code>
                  <span className="rounded bg-emerald-50 px-1.5 py-0.5 font-mono font-bold text-emerald-700 ring-1 ring-emerald-200 dark:bg-emerald-950/60 dark:text-emerald-300 dark:ring-emerald-800">
                    {ov.grade} · ¥{ov.rateCny}=$1
                  </span>
                  {ov.minTopupCny != null && (
                    <span className="text-slate-500">起充 ¥{ov.minTopupCny}</span>
                  )}
                  <span className="text-slate-400">
                    {ov.verifiedBy} · {formatRelativeTime(ov.verifiedAt)}
                  </span>
                  {ov.note && <span className="text-slate-500">· {ov.note}</span>}
                </div>
                <button
                  type="button"
                  disabled={deleteMut.isPending}
                  onClick={() => deleteMut.mutate(ov.domain)}
                  className="inline-flex items-center gap-1 rounded-md border border-rose-200 px-2 py-0.5 text-[11px] font-semibold text-rose-600 hover:bg-rose-50 dark:border-rose-900 dark:text-rose-400"
                >
                  <Trash2 className="h-3 w-3" /> 撤销
                </button>
              </div>
            ))}
          </div>
        )}
      </div>
    </div>
  );
}
