import { useEffect, useState } from "react";
import { KeyRound, MonitorUp, RotateCcw, Sparkles, Trash2, X } from "lucide-react";
import {
  createDynamicModelProcurement,
  fetchAssistedOnboardingQueue,
  importExistingProcurementAccounts,
  searchRelayCompareModels,
  startAssistedOnboardingQueue,
  upsertAdminProcurementProject,
  type AssistedQueueCandidateItem,
  type AssistedQueueStatus,
  type ProcurementCategory,
  type ProcurementProjectSummary,
  type ProcurementStage,
  type RelayCompareModelSearchHit,
} from "../../lib/api";
import {
  STAGE_META,
  type DecisionFormState,
  type ProcurementCandidateRowWithEnterprise,
  type ProjectFormState,
} from "./ProcurementTypes";

export function DecisionModal({
  project,
  form,
  onChange,
  onClose,
  onSave,
  onReset,
  saving,
  resetting,
}: {
  project: ProcurementProjectSummary;
  form: DecisionFormState;
  onChange: (next: DecisionFormState) => void;
  onClose: () => void;
  onSave: () => void;
  onReset: () => void;
  saving: boolean;
  resetting: boolean;
}) {
  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <h3 className="text-base font-bold">
            {form.isNewManual
              ? `手动录入供应商 · ${project.title}`
              : `维护供应商核价与进度 · ${form.domain}`}
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          {form.isNewManual && (
            <label className="space-y-1 sm:col-span-2">
              <span className="font-semibold">供应商域名 *</span>
              <input
                value={form.domain}
                onChange={(e) => onChange({ ...form, domain: e.target.value })}
                placeholder="如 api.example.com"
                className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
          )}

          <label className="space-y-1">
            <span className="font-semibold">核验推进阶段（仅任务记录，不代替服务端验收）</span>
            <select
              value={form.stage}
              onChange={(e) => onChange({ ...form, stage: e.target.value as ProcurementStage })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            >
              {(Object.keys(STAGE_META) as ProcurementStage[]).map((st) => (
                <option key={st} value={st}>
                  {STAGE_META[st].label}
                </option>
              ))}
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-semibold">计费方式</span>
            <select
              value={form.kindOverride}
              onChange={(e) => onChange({ ...form, kindOverride: e.target.value as "call" | "token" })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            >
              <option value="call">按次/按张</option>
              <option value="token">按量 Token</option>
            </select>
          </label>

          <label className="space-y-1">
            <span className="font-semibold">
              核定采购单价 (
              {form.kindOverride === "call"
                ? project.category === "text"
                  ? "元/次"
                  : project.unitLabel
                : "输入 元/M"}
              )
            </span>
            <input
              type="number"
              step="0.0001"
              value={form.verifiedUnitCny}
              onChange={(e) => onChange({ ...form, verifiedUnitCny: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          {form.kindOverride === "token" && (
            <label className="space-y-1">
              <span className="font-semibold">核定输出单价 (元/M)</span>
              <input
                type="number"
                step="0.0001"
                value={form.verifiedOutputCny}
                onChange={(e) => onChange({ ...form, verifiedOutputCny: e.target.value })}
                className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
          )}

          <label className="space-y-1">
            <span className="font-semibold">目标分组名</span>
            <input
              value={form.groupOverride}
              onChange={(e) => onChange({ ...form, groupOverride: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">上游原始型号名</span>
            <input
              value={form.rawModelOverride}
              onChange={(e) => onChange({ ...form, rawModelOverride: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">实付充值汇率 (¥ / $1 额度)</span>
            <input
              type="number"
              step="0.01"
              value={form.verifiedRateCny}
              onChange={(e) => onChange({ ...form, verifiedRateCny: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">最低起充 (¥) &amp; 支付方式</span>
            <div className="flex gap-2">
              <input
                type="number"
                placeholder="起充¥"
                value={form.minTopupCny}
                onChange={(e) => onChange({ ...form, minTopupCny: e.target.value })}
                className="w-24 rounded-lg border px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800"
              />
              <input
                placeholder="支付宝, 微信..."
                value={form.payMethods}
                onChange={(e) => onChange({ ...form, payMethods: e.target.value })}
                className="flex-1 rounded-lg border px-2.5 py-2 dark:border-slate-700 dark:bg-slate-800"
              />
            </div>
          </label>

          <label className="space-y-1">
            <span className="font-semibold">批准试充预算 (¥)</span>
            <input
              type="number"
              value={form.pilotBudgetCny}
              onChange={(e) => onChange({ ...form, pilotBudgetCny: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">三单对账漂移率 (%)</span>
            <input
              type="number"
              step="0.1"
              placeholder="≤15% 视为对账一致"
              value={form.billDriftPct}
              onChange={(e) => onChange({ ...form, billDriftPct: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">本站生产渠道编号</span>
            <input
              placeholder="上线后填写如 #162"
              value={form.productionChannelId}
              onChange={(e) => onChange({ ...form, productionChannelId: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <label className="space-y-1">
            <span className="font-semibold">商务联系方式 (QQ / 群 / TG / 微信)</span>
            <input
              value={form.contactOverride}
              onChange={(e) => onChange({ ...form, contactOverride: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <div className="space-y-1 pt-1 sm:col-span-2">
            <label className="inline-flex items-center gap-1.5 font-medium">
              <input
                type="checkbox"
                checked={form.testKeyReady}
                onChange={(e) => onChange({ ...form, testKeyReady: e.target.checked })}
              />
              隔离测试 Key 已就绪（禁止在此填写明文 Key）
            </label>
            <p className="text-[11px] text-slate-500 dark:text-slate-400">
              注：此处填写的核定汇率仅用于当前采购台，不会自动改写全站公开汇率等级。
            </p>
          </div>

          <label className="space-y-1 sm:col-span-2">
            <span className="font-semibold">验收 / 排雷备注（严禁填入密码或明文密钥）</span>
            <textarea
              rows={3}
              value={form.adminNote}
              onChange={(e) => onChange({ ...form, adminNote: e.target.value })}
              placeholder="记录登录后实测结论、出图分辨率或排雷原因..."
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
        </div>

        <div className="mt-4 flex flex-wrap items-center justify-between gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
          {!form.isNewManual ? (
            <button
              type="button"
              onClick={onReset}
              disabled={resetting}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs text-rose-700 hover:bg-rose-50 dark:border-rose-800 dark:text-rose-300"
            >
              <RotateCcw className="h-3.5 w-3.5" />
              恢复原始快照基线
            </button>
          ) : (
            <div />
          )}
          <div className="flex gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-xs">
              取消
            </button>
            <button
              type="button"
              disabled={!form.domain.trim() || saving}
              onClick={onSave}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {saving ? "保存中..." : "保存维护记录"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ProjectModal({
  secret,
  form,
  onChange,
  onClose,
  onSave,
  onDelete,
  onDynamicCreated,
  onError,
  saving,
}: {
  secret: string;
  form: ProjectFormState;
  onChange: (next: ProjectFormState) => void;
  onClose: () => void;
  onSave: () => void;
  onDelete: () => void;
  onDynamicCreated: (projectId: string, msg: string) => void;
  onError: (msg: string) => void;
  saving: boolean;
}) {
  const [modelPickQ, setModelPickQ] = useState("");
  const [modelPickHits, setModelPickHits] = useState<RelayCompareModelSearchHit[]>([]);
  const [liveSweepNew, setLiveSweepNew] = useState(false);
  const [creatingDynamic, setCreatingDynamic] = useState(false);

  useEffect(() => {
    if (!form.isNew) {
      setModelPickHits([]);
      return;
    }
    const timer = window.setTimeout(() => {
      searchRelayCompareModels(secret, modelPickQ)
        .then((res) => setModelPickHits(res.items || []))
        .catch(() => setModelPickHits([]));
    }, 180);
    return () => window.clearTimeout(timer);
  }, [form.isNew, modelPickQ, secret]);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <h3 className="text-base font-bold">
            {form.isNew ? "新建模型采购立项" : `维护立项参数 · ${form.title}`}
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

        {form.isNew && (
          <div className="mt-3 space-y-2 border-b border-slate-200 pb-3 text-xs dark:border-slate-800">
            <div className="font-semibold text-slate-800 dark:text-slate-100">
              从全站型号库检索并自动填入（或直接填新型号）
            </div>
            <div className="flex flex-wrap items-center gap-2">
              <input
                value={modelPickQ}
                onChange={(e) => setModelPickQ(e.target.value)}
                placeholder="搜索型号，如 deepseek / claude / wan..."
                className="min-w-[220px] flex-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 dark:border-slate-700 dark:bg-slate-800"
              />
              <label className="inline-flex items-center gap-1.5 font-medium text-slate-600 dark:text-slate-300">
                <input
                  type="checkbox"
                  checked={liveSweepNew}
                  onChange={(e) => setLiveSweepNew(e.target.checked)}
                />
                同时探扫头部大站最新报价
              </label>
            </div>
            {modelPickHits.length > 0 && (
              <div className="flex max-h-28 flex-wrap gap-1.5 overflow-y-auto">
                {modelPickHits.slice(0, 18).map((m) => (
                  <button
                    key={m.slug}
                    type="button"
                    onClick={() => {
                      const guessCat: ProcurementCategory =
                        /image|seedream|banana|flux|midjourney|mj_|z-image/i.test(m.slug)
                          ? "image"
                          : /video|seedance|veo|sora|vidu|kling|hailuo|minimax-h|suno/i.test(m.slug)
                            ? "video"
                            : "text";
                      onChange({
                        ...form,
                        id: m.slug,
                        modelSlug: m.slug,
                        title: `${m.displayName}（全网 ${m.stationCount} 站进货）`,
                        category: guessCat,
                        unitLabel: guessCat === "text" ? "元/M token" : guessCat === "image" ? "元/张" : "元/次",
                        officialCallCny: "",
                        maxCallCny: guessCat === "text" ? "5" : "2",
                        monthlyVolume: guessCat === "text" ? "150" : "10000",
                        agentiedStatus: `全网 ${m.stationCount} 站有报价 (${m.family})`,
                      });
                    }}
                    className="rounded-md border border-slate-200 bg-slate-50 px-2 py-1 text-[11px] font-medium hover:border-blue-300 hover:bg-blue-50 dark:border-slate-700 dark:bg-slate-800"
                  >
                    <span className="font-mono font-bold">{m.slug}</span>{" "}
                    <span className="text-slate-500">({m.stationCount}站)</span>
                  </button>
                ))}
              </div>
            )}
          </div>
        )}

        <div className="mt-4 grid grid-cols-1 gap-3 text-xs sm:grid-cols-2">
          <label className="space-y-1">
            <span className="font-semibold">立项 ID (英文标识) *</span>
            <input
              disabled={!form.isNew}
              value={form.id}
              onChange={(e) => onChange({ ...form, id: e.target.value })}
              placeholder="如 kling-v2.6 或 deepseek-v4"
              className="w-full rounded-lg border px-3 py-2 disabled:opacity-60 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">模型标识 Slug *</span>
            <input
              value={form.modelSlug}
              onChange={(e) =>
                onChange({
                  ...form,
                  modelSlug: e.target.value,
                  id: form.isNew && !form.id ? e.target.value : form.id,
                })
              }
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="font-semibold">立项标题 *</span>
            <input
              value={form.title}
              onChange={(e) => onChange({ ...form, title: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">模型品类</span>
            <select
              value={form.category}
              onChange={(e) => {
                const cat = e.target.value as ProcurementCategory;
                onChange({
                  ...form,
                  category: cat,
                  unitLabel: cat === "text" ? "元/M token" : cat === "image" ? "元/张" : "元/次",
                });
              }}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            >
              <option value="image">图片模型</option>
              <option value="video">视频模型</option>
              <option value="text">文本模型</option>
            </select>
          </label>
          <label className="space-y-1">
            <span className="font-semibold">计价单位说明</span>
            <input
              value={form.unitLabel}
              onChange={(e) => onChange({ ...form, unitLabel: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">官方/现网基准按次单价 (¥)</span>
            <input
              type="number"
              step="0.001"
              value={form.officialCallCny}
              onChange={(e) => onChange({ ...form, officialCallCny: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">进货最高限价上限 (¥)</span>
            <input
              type="number"
              step="0.001"
              value={form.maxCallCny}
              onChange={(e) => onChange({ ...form, maxCallCny: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">预计采购量</span>
            <input
              type="number"
              value={form.monthlyVolume}
              onChange={(e) => onChange({ ...form, monthlyVolume: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1">
            <span className="font-semibold">本站零售定价说明</span>
            <input
              value={form.retailPriceNote}
              onChange={(e) => onChange({ ...form, retailPriceNote: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="font-semibold">现网渠道状态 / 缺口说明</span>
            <input
              value={form.agentiedStatus}
              onChange={(e) => onChange({ ...form, agentiedStatus: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
          <label className="space-y-1 sm:col-span-2">
            <span className="font-semibold">立项补充备注</span>
            <textarea
              rows={2}
              value={form.notes}
              onChange={(e) => onChange({ ...form, notes: e.target.value })}
              className="w-full rounded-lg border px-3 py-2 dark:border-slate-700 dark:bg-slate-800"
            />
          </label>
        </div>

        <div className="mt-4 flex items-center justify-between border-t border-slate-200 pt-3 dark:border-slate-800">
          {!form.isNew ? (
            <button
              type="button"
              onClick={onDelete}
              className="inline-flex items-center gap-1 rounded-lg border border-rose-200 px-3 py-2 text-xs text-rose-700 hover:bg-rose-50"
            >
              <Trash2 className="h-3.5 w-3.5" />
              移除立项
            </button>
          ) : (
            <div />
          )}

          <div className="flex flex-wrap gap-2">
            <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2 text-xs">
              取消
            </button>
            {form.isNew && (
              <button
                type="button"
                disabled={!form.id.trim() || !form.modelSlug.trim() || !form.title.trim() || creatingDynamic}
                onClick={async () => {
                  setCreatingDynamic(true);
                  try {
                    const res = await createDynamicModelProcurement(secret, {
                      slug: form.modelSlug.trim(),
                      title: form.title.trim(),
                      category: form.category,
                      officialCallCny: form.officialCallCny ? Number(form.officialCallCny) : null,
                      maxCallCny: form.maxCallCny ? Number(form.maxCallCny) : null,
                      monthlyVolume: Math.max(1, Number(form.monthlyVolume) || 10000),
                      liveSweep: liveSweepNew,
                    });
                    await upsertAdminProcurementProject(secret, res.projectId, {
                      modelSlug: form.modelSlug.trim(),
                      title: form.title.trim(),
                      category: form.category,
                      unitLabel: form.unitLabel.trim(),
                      officialCallCny: form.officialCallCny ? Number(form.officialCallCny) : null,
                      maxCallCny: form.maxCallCny ? Number(form.maxCallCny) : null,
                      monthlyVolume: Math.max(1, Number(form.monthlyVolume) || 10000),
                      agentiedStatus:
                        form.agentiedStatus.trim() ||
                        `全网 ${res.activeStationsCount} 站有报价 · 入围候选 ${res.shortlistedCount} 站`,
                      retailPriceNote: form.retailPriceNote.trim(),
                      notes: form.notes.trim(),
                      runId: res.runId,
                      activeStationsCount: res.activeStationsCount,
                      seedRows: res.seedRows,
                    });
                    onDynamicCreated(
                      res.projectId,
                      `已扫描全网并生成「${form.title}」立项（发现 ${res.activeStationsCount} 站 · 入围 ${res.shortlistedCount} 站）`,
                    );
                  } catch (e: unknown) {
                    onError(e instanceof Error ? e.message : "全网扫描立项失败（请确认本地桥接已运行）");
                  } finally {
                    setCreatingDynamic(false);
                  }
                }}
                className="inline-flex items-center gap-1 rounded-lg bg-indigo-600 px-3.5 py-2 text-xs font-semibold text-white hover:bg-indigo-700 disabled:opacity-40"
              >
                <Sparkles className="h-3.5 w-3.5" />
                {creatingDynamic ? "正在全网扫描..." : "一键扫描并建池"}
              </button>
            )}
            <button
              type="button"
              disabled={!form.id.trim() || !form.modelSlug.trim() || !form.title.trim() || saving}
              onClick={onSave}
              className="rounded-lg bg-blue-600 px-4 py-2 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-40"
            >
              {saving ? "保存中..." : "仅保存配置"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}

export function AssistedQueueModal({
  secret,
  rows,
  onClose,
  onToast,
  onInvalidate,
}: {
  secret: string;
  rows: ProcurementCandidateRowWithEnterprise[];
  onClose: () => void;
  onToast: (kind: "ok" | "err", text: string) => void;
  onInvalidate: () => void;
}) {
  const [scope, setScope] = useState<"project" | "turnstile" | "email">("project");
  const [email, setEmail] = useState("");
  const [openGmail, setOpenGmail] = useState(true);
  const [items, setItems] = useState<AssistedQueueCandidateItem[]>([]);
  const [selected, setSelected] = useState<Record<string, boolean>>({});
  const [status, setStatus] = useState<AssistedQueueStatus | null>(null);
  const [loading, setLoading] = useState(false);

  const loadScope = async (nextScope: "project" | "turnstile" | "email") => {
    setScope(nextScope);
    setLoading(true);
    try {
      const projUnlogged = rows.filter((r) => !r.loggedIn).slice(0, 40).map((r) => r.domain);
      const res = await fetchAssistedOnboardingQueue(secret, {
        domains: nextScope === "project" && projUnlogged.length > 0 ? projUnlogged : undefined,
        email,
      });
      const filtered = res.items.filter((it) => {
        if (nextScope === "turnstile") return it.category.startsWith("TURNSTILE");
        if (nextScope === "email") return it.category === "EMAIL_ONLY";
        return !it.loggedIn;
      });
      setItems(filtered);
      const sel: Record<string, boolean> = {};
      filtered.slice(0, 12).forEach((it) => {
        sel[it.domain] = true;
      });
      setSelected(sel);
      setStatus(res.queueState);
      if (res.defaultEmail && !email) setEmail(res.defaultEmail);
    } catch (e: unknown) {
      onToast("err", e instanceof Error ? e.message : "加载半自动队列失败（请确认本地桥接运行中）");
    } finally {
      setLoading(false);
    }
  };

  useEffect(() => {
    void loadScope("project");
  }, []);

  const selectedDomains = items.filter((it) => selected[it.domain]).map((it) => it.domain);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-3xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-base font-bold">
            <Sparkles className="h-4 w-4 text-amber-500" />
            半自动合作开户队列
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-3 text-xs">
          <p className="border-l-2 border-amber-400 pl-3 text-slate-600 dark:text-slate-300">
            自动打开注册页并预填用户名、别名邮箱与密码，你只需完成人机验证或填写邮箱验证码后提交，登录成功即自动保存并创建探测 Key。
          </p>

          <div className="flex flex-wrap items-center justify-between gap-2">
            <div className="flex flex-wrap gap-1.5">
              {(
                [
                  ["project", "当前项目未登录"],
                  ["turnstile", "全库人机验证待点站"],
                  ["email", "全库仅邮箱验证站"],
                ] as const
              ).map(([k, lbl]) => (
                <button
                  key={k}
                  type="button"
                  onClick={() => void loadScope(k)}
                  className={`rounded-lg px-2.5 py-1.5 font-semibold ${
                    scope === k
                      ? "bg-amber-500 text-white"
                      : "border border-slate-200 bg-slate-50 text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200"
                  }`}
                >
                  {lbl}
                </button>
              ))}
            </div>
            <label className="flex items-center gap-2">
              <span>接收别名邮箱：</span>
              <input
                value={email}
                onChange={(e) => setEmail(e.target.value)}
                className="w-48 rounded-lg border px-2.5 py-1 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
          </div>

          <label className="flex items-center gap-2">
            <input type="checkbox" checked={openGmail} onChange={(e) => setOpenGmail(e.target.checked)} />
            <span>同窗口左侧顺便打开 Gmail 收件箱标签页</span>
          </label>

          {status?.running && (
            <div className="flex items-center justify-between border-y border-indigo-200 py-2 font-semibold text-indigo-800 dark:border-indigo-800 dark:text-indigo-200">
              <span>
                进行中：第 {(status.activeIndex ?? 0) + 1} / {status.total ?? 0} 站 ·{" "}
                <span className="font-mono">{status.currentDomain || "-"}</span>
              </span>
              <button
                type="button"
                onClick={async () => {
                  const res = await fetchAssistedOnboardingQueue(secret, { email });
                  setStatus(res.queueState);
                  if ((res.queueState.savedCount ?? 0) > 0) onInvalidate();
                }}
                className="rounded border border-indigo-300 px-2 py-0.5 text-[11px]"
              >
                刷新进度 (已入库 {status.savedCount ?? 0})
              </button>
            </div>
          )}

          <div className="max-h-64 overflow-y-auto border-y border-slate-200 dark:border-slate-700">
            <table className="w-full text-left text-[11px]">
              <thead className="bg-slate-50 dark:bg-slate-800">
                <tr>
                  <th className="p-2">选</th>
                  <th className="p-2">站点域名</th>
                  <th className="p-2">类型</th>
                  <th className="p-2">预填账号 / 邮箱 / 密码</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((it) => (
                  <tr key={it.domain}>
                    <td className="p-2">
                      <input
                        type="checkbox"
                        checked={Boolean(selected[it.domain])}
                        onChange={(e) => setSelected({ ...selected, [it.domain]: e.target.checked })}
                      />
                    </td>
                    <td className="p-2 font-mono font-semibold">{it.domain}</td>
                    <td className="p-2">
                      {it.category === "TURNSTILE_ONLY"
                        ? "人机验证"
                        : it.category === "TURNSTILE_PLUS_EMAIL"
                          ? "人机+邮箱"
                          : it.category === "EMAIL_ONLY"
                            ? "邮箱验证"
                            : it.category}
                    </td>
                    <td className="p-2 font-mono text-[10.5px] text-slate-600 dark:text-slate-300">
                      {it.prepared.username} · {it.prepared.email} · {it.prepared.password ? "••••••••" : "未生成"}
                    </td>
                  </tr>
                ))}
                {!loading && items.length === 0 && (
                  <tr>
                    <td colSpan={4} className="p-6 text-center text-slate-400">
                      当前筛选下暂无未登录站点
                    </td>
                  </tr>
                )}
              </tbody>
            </table>
          </div>

          <div className="flex items-center justify-between pt-2">
            <span className="text-slate-500">
              已选中 <b>{selectedDomains.length}</b> 家站（单轮最多 50 家）
            </span>
            <div className="flex gap-2">
              <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2">
                关闭
              </button>
              <button
                type="button"
                disabled={loading || selectedDomains.length === 0}
                onClick={async () => {
                  try {
                    const res = await startAssistedOnboardingQueue(secret, {
                      domains: selectedDomains,
                      customEmail: email.trim() || undefined,
                      openGmail,
                    });
                    setStatus(res.queueState);
                    onToast("ok", res.message);
                  } catch (e: unknown) {
                    onToast("err", e instanceof Error ? e.message : "启动半自动队列失败");
                  }
                }}
                className="inline-flex items-center gap-1.5 rounded-lg bg-amber-500 px-4 py-2 font-semibold text-white hover:bg-amber-600 disabled:opacity-40"
              >
                <MonitorUp className="h-3.5 w-3.5" />
                启动合作开户窗口
              </button>
            </div>
          </div>
        </div>
      </div>
    </div>
  );
}

export function ImportAccountsModal({
  secret,
  rows,
  onClose,
  onToast,
  onInvalidate,
}: {
  secret: string;
  rows: ProcurementCandidateRowWithEnterprise[];
  onClose: () => void;
  onToast: (kind: "ok" | "err", text: string) => void;
  onInvalidate: () => void;
}) {
  const [linesText, setLinesText] = useState("");
  const [commonUser, setCommonUser] = useState("");
  const [commonPass, setCommonPass] = useState("");
  const [importing, setImporting] = useState(false);
  const [results, setResults] = useState<Array<{ domain: string; status: string; detail?: string }> | null>(null);

  return (
    <div className="fixed inset-0 z-50 flex items-center justify-center bg-black/50 p-4">
      <div className="max-h-[90vh] w-full max-w-2xl overflow-y-auto rounded-xl border border-slate-200 bg-white p-5 shadow-xl dark:border-slate-700 dark:bg-slate-900">
        <div className="flex items-center justify-between border-b border-slate-200 pb-3 dark:border-slate-800">
          <h3 className="flex items-center gap-2 text-base font-bold">
            <KeyRound className="h-4 w-4 text-emerald-600" />
            批量导入 / 自动试登已有账号
          </h3>
          <button type="button" onClick={onClose}>
            <X className="h-4 w-4" />
          </button>
        </div>

        <div className="mt-4 space-y-4 text-xs">
          <p className="border-l-2 border-emerald-500 pl-3 text-slate-600 dark:text-slate-300">
            粘贴已注册账号或填写常用账密，后台并行登录并创建隔离测试令牌，不触碰任何人机验证。
          </p>

          <label className="block space-y-1">
            <span className="font-semibold">方式一：按行贴入「域名 用户名/邮箱 密码」</span>
            <textarea
              rows={5}
              value={linesText}
              onChange={(e) => setLinesText(e.target.value)}
              placeholder={"example1.com myuser1 mypass123\nexample2.top ops@example.com mypass456"}
              className="w-full rounded-lg border px-3 py-2 font-mono text-[11px] dark:border-slate-700 dark:bg-slate-800"
            />
          </label>

          <div className="grid grid-cols-1 gap-3 border-t border-slate-200 pt-3 sm:grid-cols-2 dark:border-slate-800">
            <div className="font-semibold sm:col-span-2">方式二：常用账号批量试登当前项目未登录候选</div>
            <label className="space-y-1">
              <span>常用用户名 / 邮箱</span>
              <input
                value={commonUser}
                onChange={(e) => setCommonUser(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
            <label className="space-y-1">
              <span>常用密码</span>
              <input
                type="password"
                value={commonPass}
                onChange={(e) => setCommonPass(e.target.value)}
                className="w-full rounded-lg border px-3 py-1.5 dark:border-slate-700 dark:bg-slate-800"
              />
            </label>
          </div>

          {results && (
            <div className="max-h-48 divide-y divide-slate-100 overflow-y-auto border-y border-slate-200 dark:divide-slate-800 dark:border-slate-800">
              {results.map((item) => (
                <div key={item.domain} className="flex items-center justify-between py-1.5 text-[11px]">
                  <span className="font-mono font-semibold">{item.domain}</span>
                  <span
                    className={
                      item.status === "logged_in"
                        ? "font-semibold text-emerald-600"
                        : item.status === "captcha_required"
                          ? "text-amber-600"
                          : "text-slate-500"
                    }
                  >
                    {item.status === "logged_in"
                      ? `已登录入库${item.detail ? ` (${item.detail})` : ""}`
                      : item.status === "captcha_required"
                        ? "需人机验证（请点该行开窗登录）"
                        : `${item.status}${item.detail ? ` (${item.detail})` : ""}`}
                  </span>
                </div>
              ))}
            </div>
          )}

          <div className="flex justify-end gap-2 border-t border-slate-200 pt-3 dark:border-slate-800">
            <button type="button" onClick={onClose} className="rounded-lg border px-4 py-2">
              关闭
            </button>
            <button
              type="button"
              disabled={importing || (!linesText.trim() && !(commonUser.trim() && commonPass.trim()))}
              onClick={async () => {
                setImporting(true);
                setResults(null);
                try {
                  const targetDomains =
                    commonUser.trim() && commonPass.trim()
                      ? rows.filter((r) => !r.loggedIn).slice(0, 60).map((r) => r.domain)
                      : undefined;
                  const res = await importExistingProcurementAccounts(secret, {
                    linesText: linesText.trim() || undefined,
                    commonUsername: commonUser.trim() || undefined,
                    commonPassword: commonPass.trim() || undefined,
                    targetDomains,
                  });
                  setResults(res.results);
                  onToast(
                    res.loggedInCount > 0 ? "ok" : "err",
                    `共尝试 ${res.attempted} 家站，成功登录入库 ${res.loggedInCount} 家。`,
                  );
                  if (res.loggedInCount > 0) onInvalidate();
                } catch (e: unknown) {
                  onToast("err", e instanceof Error ? e.message : "导入尝试失败（请确认本地桥接运行中）");
                } finally {
                  setImporting(false);
                }
              }}
              className="inline-flex items-center gap-1.5 rounded-lg bg-emerald-600 px-4 py-2 font-semibold text-white hover:bg-emerald-700 disabled:opacity-40"
            >
              <KeyRound className="h-3.5 w-3.5" />
              {importing ? "正在并行登录校验..." : "立即批量登录入库"}
            </button>
          </div>
        </div>
      </div>
    </div>
  );
}
