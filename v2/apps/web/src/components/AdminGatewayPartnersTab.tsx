import { useMemo, useState, type FormEvent } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import {
  AlertTriangle,
  Check,
  ChevronDown,
  ChevronUp,
  Copy,
  Edit3,
  FileSpreadsheet,
  PauseCircle,
  PlayCircle,
  Plus,
  RefreshCw,
  SlidersHorizontal,
  Users,
} from "lucide-react";
import {
  adminGetGatewayPartnerStatement,
  adminListGatewayPartners,
  adminListGatewayPartnerTiers,
  adminUpsertGatewayPartner,
  adminUpsertGatewayPartnerTier,
  type GatewayPartnerAdminItem,
  type GatewayPartnerTierItem,
} from "../lib/api";
import { copyTextHonestly } from "../lib/gatewayClient";

interface AdminGatewayPartnersTabProps {
  secret: string;
  notify: (kind: "ok" | "err", text: string) => void;
}

const CHANNEL_OPTIONS = [
  { value: "x_twitter", label: "X (Twitter) 博主" },
  { value: "youtube_bilibili", label: "B站 / YouTube / 视频号" },
  { value: "blog_wechat", label: "公众号 / 博客 / 掘金" },
  { value: "github_oss", label: "开源项目 / GitHub" },
  { value: "community", label: "技术社群 / 知识星球" },
  { value: "enterprise_advisor", label: "企业顾问 / 集成商" },
] as const;

const CHANNEL_LABEL_MAP: Record<string, string> = Object.fromEntries(
  CHANNEL_OPTIONS.map((o) => [o.value, o.label]),
);

const STATUS_META: Record<
  GatewayPartnerAdminItem["status"],
  { label: string; badgeClass: string }
> = {
  active: {
    label: "启用中",
    badgeClass:
      "bg-emerald-50 text-emerald-700 border-emerald-200 dark:bg-emerald-950/40 dark:text-emerald-300 dark:border-emerald-800/70",
  },
  paused: {
    label: "已暂停",
    badgeClass:
      "bg-amber-50 text-amber-700 border-amber-200 dark:bg-amber-950/40 dark:text-amber-300 dark:border-amber-800/70",
  },
  revoked: {
    label: "已停用",
    badgeClass:
      "bg-rose-50 text-rose-700 border-rose-200 dark:bg-rose-950/40 dark:text-rose-300 dark:border-rose-800/70",
  },
};

const TIER_LABELS: Record<string, string> = {
  high: "高毛利档",
  mid: "中毛利档",
  thin: "薄利档",
  excluded: "成本直供 (0%)",
  unmapped: "未配置 (0%)",
};

function currentBeijingMonth(): string {
  const bj = new Date(Date.now() + 8 * 3600_000);
  const y = bj.getUTCFullYear();
  const m = String(bj.getUTCMonth() + 1).padStart(2, "0");
  return `${y}-${m}`;
}

function fmtCny(v: number): string {
  if (!Number.isFinite(v)) return "¥0.00";
  return Math.abs(v) > 0 && Math.abs(v) < 0.01 ? `¥${v.toFixed(4)}` : `¥${v.toFixed(2)}`;
}

function fmtPct(bps: number): string {
  return `${(bps / 100).toFixed(bps % 100 === 0 ? 0 : 1)}%`;
}

function resolvePublicOrigin(): string {
  if (typeof window !== "undefined" && window.location?.origin) {
    return window.location.origin.replace(/\/+$/, "");
  }
  return "https://agentied.work";
}

export function AdminGatewayPartnersTab({ secret, notify }: AdminGatewayPartnersTabProps) {
  const qc = useQueryClient();
  const origin = useMemo(() => resolvePublicOrigin(), []);

  // Form state
  const [editingCode, setEditingCode] = useState<string | null>(null);
  const [code, setCode] = useState("");
  const [displayName, setDisplayName] = useState("");
  const [channelType, setChannelType] = useState<string>("x_twitter");
  const [status, setStatus] = useState<"active" | "paused" | "revoked">("active");
  const [windowDays, setWindowDays] = useState("180");
  const [expiresAt, setExpiresAt] = useState("");
  const [notes, setNotes] = useState("");

  // Copy state & statement state
  const [copyStatus, setCopyStatus] = useState<Record<string, "ok" | "err">>({});
  const [selectedCode, setSelectedCode] = useState<string | null>(null);
  const [statementMonth, setStatementMonth] = useState<string>(() => currentBeijingMonth());

  // Collapsible model commission tiers editor
  const [tiersOpen, setTiersOpen] = useState(false);
  const [tierModelId, setTierModelId] = useState("");
  const [tierLevel, setTierLevel] = useState<GatewayPartnerTierItem["tier"]>("mid");
  const [tierPct, setTierPct] = useState("5");
  const [tierNote, setTierNote] = useState("");

  const partnersQ = useQuery({
    queryKey: ["admin-gateway-partners", secret],
    queryFn: () => adminListGatewayPartners(secret),
    enabled: Boolean(secret),
    staleTime: 15_000,
  });

  const tiersQ = useQuery({
    queryKey: ["admin-gateway-partner-tiers", secret],
    queryFn: () => adminListGatewayPartnerTiers(secret),
    enabled: Boolean(secret && tiersOpen),
    staleTime: 30_000,
  });

  const saveTierMut = useMutation({
    mutationFn: () => {
      const pctNum = Number(tierPct);
      const bps = tierLevel === "excluded" ? 0 : Math.max(0, Math.min(3000, Math.round(pctNum * 100)));
      return adminUpsertGatewayPartnerTier(secret, tierModelId.trim(), {
        tier: tierLevel,
        commissionBps: bps,
        note: tierNote.trim() || null,
      });
    },
    onSuccess: (res) => {
      notify("ok", `已更新 ${res.item.modelId} 分佣档位：${TIER_LABELS[res.item.tier] || res.item.tier} ${fmtPct(res.item.commissionBps)}`);
      setTierModelId("");
      setTierNote("");
      void qc.invalidateQueries({ queryKey: ["admin-gateway-partner-tiers"] });
      if (selectedCode) {
        void qc.invalidateQueries({ queryKey: ["admin-gateway-partner-statement"] });
      }
    },
    onError: (err: unknown) => {
      notify("err", err instanceof Error ? err.message : "分档更新失败");
    },
  });

  const partners = partnersQ.data?.partners ?? [];

  const statementQ = useQuery({
    queryKey: ["admin-gateway-partner-statement", secret, selectedCode, statementMonth],
    queryFn: () => adminGetGatewayPartnerStatement(secret, selectedCode!, statementMonth),
    enabled: Boolean(secret && selectedCode && /^\d{4}-\d{2}$/.test(statementMonth)),
    staleTime: 15_000,
  });

  const upsertMut = useMutation({
    mutationFn: () => {
      const parsedDays = Math.max(1, Math.min(365, Math.trunc(Number(windowDays) || 180)));
      return adminUpsertGatewayPartner(secret, {
        code: code.trim().toLowerCase(),
        displayName: displayName.trim(),
        channelType,
        status,
        attributionWindowDays: parsedDays,
        expiresAt: expiresAt.trim() ? expiresAt.trim() : null,
        notes: notes.trim() ? notes.trim() : null,
      });
    },
    onSuccess: (res) => {
      notify("ok", `已保存自营合伙人「${res.partner.displayName}」（码：${res.partner.code}）`);
      void qc.invalidateQueries({ queryKey: ["admin-gateway-partners"] });
      if (selectedCode === res.partner.code) {
        void qc.invalidateQueries({ queryKey: ["admin-gateway-partner-statement"] });
      }
      resetForm();
    },
    onError: (err: unknown) => {
      notify("err", err instanceof Error ? err.message : "保存失败");
    },
  });

  const toggleStatusMut = useMutation({
    mutationFn: (item: GatewayPartnerAdminItem) => {
      const nextStatus: "active" | "paused" = item.status === "active" ? "paused" : "active";
      return adminUpsertGatewayPartner(secret, {
        code: item.code,
        displayName: item.displayName,
        channelType: item.channelType,
        status: nextStatus,
        attributionWindowDays: item.attributionWindowDays,
        expiresAt: item.expiresAt,
        notes: item.notes,
      });
    },
    onSuccess: (res) => {
      notify(
        "ok",
        `已将「${res.partner.displayName}」切换为${STATUS_META[res.partner.status].label}`,
      );
      void qc.invalidateQueries({ queryKey: ["admin-gateway-partners"] });
    },
    onError: (err: unknown) => {
      notify("err", err instanceof Error ? err.message : "状态更新失败");
    },
  });

  const resetForm = () => {
    setEditingCode(null);
    setCode("");
    setDisplayName("");
    setChannelType("x_twitter");
    setStatus("active");
    setWindowDays("180");
    setExpiresAt("");
    setNotes("");
  };

  const startEdit = (item: GatewayPartnerAdminItem) => {
    setEditingCode(item.code);
    setCode(item.code);
    setDisplayName(item.displayName);
    setChannelType(item.channelType || "x_twitter");
    setStatus(item.status);
    setWindowDays(String(item.attributionWindowDays || 180));
    setExpiresAt(item.expiresAt || "");
    setNotes(item.notes || "");
  };

  const handleCopy = async (key: string, text: string, label: string) => {
    const ok = await copyTextHonestly(text);
    setCopyStatus((prev) => ({ ...prev, [key]: ok ? "ok" : "err" }));
    if (ok) {
      notify("ok", `已复制${label}`);
    } else {
      notify("err", `复制${label}失败，请手动复制`);
    }
    window.setTimeout(() => {
      setCopyStatus((prev) => {
        const next = { ...prev };
        delete next[key];
        return next;
      });
    }, 1800);
  };

  const handleSubmit = (e: FormEvent) => {
    e.preventDefault();
    if (!code.trim()) {
      notify("err", "请填写邀请码标识（如 x20k）");
      return;
    }
    if (!displayName.trim()) {
      notify("err", "请填写展示名称");
      return;
    }
    upsertMut.mutate();
  };

  const copyStatementSummary = async () => {
    const st = statementQ.data;
    if (!st) return;
    const tierEst =
      st.summary.tierEstimatedCommissionCny ??
      st.summary.payableCommissionCny + st.summary.pendingCostAuditCommissionCny;
    const lines = [
      `自营 API 合伙人月度对账单（${st.month} · 北京时间）`,
      `合作方：${st.partner.displayName}（邀请码：${st.partner.code}）`,
      `归因新客：本月新增 ${st.partner.newBoundUsersInMonth} 人 / 累计有效 ${st.partner.totalBoundUsers} 人`,
      `已结算付费净消耗：${fmtCny(st.summary.paidRevenueCny)}（已核逐笔成本 ${fmtCny(st.summary.pricedRevenueCny)} / 静态分档复核 ${fmtCny(st.summary.unpricedRevenueCny)}）`,
      `按静态分档合计佣金（含税前参考）：${fmtCny(tierEst)}（其中逐笔成本已核 ${fmtCny(st.summary.payableCommissionCny)}，待人工核对进价 ${fmtCny(st.summary.pendingCostAuditCommissionCny)}）`,
      `复核扣减参考：人工赠额 ${fmtCny(st.deductionAudit.adminCreditCny)} / 退款 ${fmtCny(st.deductionAudit.usageRefundCny)}`,
      "",
      "分模型明细：",
      ...(st.breakdown.length > 0
        ? st.breakdown.map((r) => {
            const rowEst = r.tierEstimatedCommissionCny ?? r.payableCommissionCny + r.pendingCostAuditCommissionCny;
            return `- ${r.modelId}｜${TIER_LABELS[r.tier] || r.tier} ${fmtPct(r.commissionBps)}｜${r.settledOrders}笔/${r.activePayingUsers}人｜净消耗 ${fmtCny(r.paidRevenueCny)}｜分档佣金 ${fmtCny(rowEst)}`;
          })
        : ["- 本月暂无已结算付费消耗"]),
    ].filter(Boolean);
    await handleCopy("stmt-summary", lines.join("\n"), "对账单文本");
  };

  const activeCount = partners.filter((p) => p.status === "active").length;
  const totalBound = partners.reduce((acc, p) => acc + p.activeBoundUsers, 0);

  return (
    <div className="space-y-4">
      {/* Header & Isolation Summary */}
      <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div>
            <h2 className="text-[15px] font-bold text-slate-900 dark:text-white">
              自营 API 合伙人与邀请码管理
            </h2>
            <p className="mt-0.5 text-xs text-slate-500 dark:text-slate-400">
              独立于公榜与第三方返佣，仅归因通过专属 /api 链接或手动邀请码确认注册的新客，按北京自然月核对已结净实付消耗。
            </p>
          </div>
          <div className="flex items-center gap-3 text-xs text-slate-600 dark:text-slate-300">
            <span className="tnum">
              启用中 <strong className="text-slate-900 dark:text-white">{activeCount}</strong> / {partners.length}
            </span>
            <span className="text-slate-300 dark:text-slate-700">|</span>
            <span className="tnum">
              有效归因新客 <strong className="text-slate-900 dark:text-white">{totalBound}</strong> 人
            </span>
            <button
              type="button"
              onClick={() => void partnersQ.refetch()}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs font-medium text-slate-700 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${partnersQ.isFetching ? "animate-spin" : ""}`} />
              刷新
            </button>
          </div>
        </div>

        {/* Create / Edit Partner Form */}
        <form
          onSubmit={handleSubmit}
          className="mt-4 grid grid-cols-1 gap-3 border-t border-slate-100 pt-4 text-xs sm:grid-cols-2 lg:grid-cols-4 dark:border-slate-800"
        >
          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-200">
              邀请码标识
            </label>
            <input
              type="text"
              required
              readOnly={Boolean(editingCode)}
              value={code}
              onChange={(e) => setCode(e.target.value)}
              placeholder="如 x20k（2-32位小写字母/数字）"
              className={`mt-1 w-full rounded-lg border border-slate-200 px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:text-white ${
                editingCode
                  ? "bg-slate-100 text-slate-500 dark:bg-slate-800"
                  : "bg-white text-slate-900 dark:bg-slate-950"
              }`}
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-200">
              前台展示名称
            </label>
            <input
              type="text"
              required
              maxLength={64}
              value={displayName}
              onChange={(e) => setDisplayName(e.target.value)}
              placeholder="如 张三AI笔记（落地页披露用）"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          <div>
            <label className="block font-semibold text-slate-700 dark:text-slate-200">
              推广渠道
            </label>
            <select
              value={channelType}
              onChange={(e) => setChannelType(e.target.value)}
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            >
              {CHANNEL_OPTIONS.map((opt) => (
                <option key={opt.value} value={opt.value}>
                  {opt.label}
                </option>
              ))}
            </select>
          </div>

          <div className="grid grid-cols-2 gap-2">
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200">
                状态
              </label>
              <select
                value={status}
                onChange={(e) => setStatus(e.target.value as "active" | "paused" | "revoked")}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              >
                <option value="active">启用中</option>
                <option value="paused">暂停新归因</option>
                <option value="revoked">停用</option>
              </select>
            </div>
            <div>
              <label className="block font-semibold text-slate-700 dark:text-slate-200">
                归因窗口(天)
              </label>
              <input
                type="number"
                min={1}
                max={365}
                value={windowDays}
                onChange={(e) => setWindowDays(e.target.value)}
                className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
            </div>
          </div>

          <div>
            <label className="block font-medium text-slate-600 dark:text-slate-400">
              活动截止时间（可选 UTC，留空长期）
            </label>
            <input
              type="text"
              value={expiresAt}
              onChange={(e) => setExpiresAt(e.target.value)}
              placeholder="如 2027-06-30T15:59:59Z"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          <div className="sm:col-span-2">
            <label className="block font-medium text-slate-600 dark:text-slate-400">
              内部备注（仅后台可见，可记 X 主页 / 签约条款）
            </label>
            <input
              type="text"
              maxLength={300}
              value={notes}
              onChange={(e) => setNotes(e.target.value)}
              placeholder="如 @handle · 首批试跑 180 天 · Claude Fable 5.2 按 0%"
              className="mt-1 w-full rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
            />
          </div>

          <div className="flex items-end justify-end gap-2">
            {editingCode && (
              <button
                type="button"
                onClick={resetForm}
                className="rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-300"
              >
                取消编辑
              </button>
            )}
            <button
              type="submit"
              disabled={upsertMut.isPending}
              className="inline-flex items-center gap-1 rounded-lg bg-blue-600 px-3.5 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
            >
              <Plus className="h-3.5 w-3.5" />
              {upsertMut.isPending
                ? "保存中…"
                : editingCode
                  ? "保存修改"
                  : "新建合伙人"}
            </button>
          </div>
        </form>
      </div>

      {/* Partner List Table */}
      <div className="overflow-hidden rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        {partnersQ.isLoading ? (
          <div className="p-8 text-center text-xs text-slate-500">正在加载自营合伙人列表…</div>
        ) : partnersQ.isError ? (
          <div className="p-6 text-center text-xs text-rose-600">
            加载失败：{partnersQ.error instanceof Error ? partnersQ.error.message : "请检查管理员密钥"}
          </div>
        ) : partners.length === 0 ? (
          <div className="p-8 text-center text-xs text-slate-500">
            暂无自营合伙人。在上方填写邀请码（例如 <code className="font-mono">x20k</code>）即可生成专属推广链接与短邀请码。
          </div>
        ) : (
          <div className="overflow-x-auto">
            <table className="w-full text-left text-xs">
              <thead className="border-b border-slate-100 bg-slate-50/70 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:bg-slate-950/50 dark:text-slate-400">
                <tr>
                  <th className="px-4 py-2.5">邀请码 / 展示名</th>
                  <th className="px-3 py-2.5">渠道与状态</th>
                  <th className="px-3 py-2.5 text-right">归因新客</th>
                  <th className="px-3 py-2.5">窗口 / 截止</th>
                  <th className="px-3 py-2.5">专属链接与邀请码</th>
                  <th className="px-4 py-2.5 text-right">操作</th>
                </tr>
              </thead>
              <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                {partners.map((p) => {
                  const stMeta = STATUS_META[p.status] ?? STATUS_META.active;
                  const fullPartnerUrl = `${origin}${p.landingUrl}`;
                  const fullInviteUrl = `${origin}${p.inviteUrl}`;
                  const isSelected = selectedCode === p.code;
                  return (
                    <tr
                      key={p.code}
                      className={
                        isSelected
                          ? "bg-blue-50/40 dark:bg-blue-950/20"
                          : "hover:bg-slate-50/60 dark:hover:bg-slate-800/30"
                      }
                    >
                      <td className="px-4 py-3 align-top">
                        <div className="font-semibold text-slate-900 dark:text-white">
                          {p.displayName}
                        </div>
                        <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {p.code}
                        </div>
                        {p.notes && (
                          <div className="mt-1 max-w-[240px] truncate text-[11px] text-slate-400" title={p.notes}>
                            {p.notes}
                          </div>
                        )}
                      </td>
                      <td className="px-3 py-3 align-top">
                        <span
                          className={`inline-flex items-center rounded-full border px-2 py-0.5 text-[11px] font-medium ${stMeta.badgeClass}`}
                        >
                          {stMeta.label}
                        </span>
                        <div className="mt-1 text-[11px] text-slate-500">
                          {CHANNEL_LABEL_MAP[p.channelType] || p.channelType}
                        </div>
                      </td>
                      <td className="px-3 py-3 text-right align-top font-mono text-sm font-bold text-slate-900 tnum dark:text-white">
                        {p.activeBoundUsers}
                      </td>
                      <td className="px-3 py-3 align-top text-[11px] text-slate-600 dark:text-slate-300">
                        <div>{p.attributionWindowDays} 天</div>
                        <div className="mt-0.5 font-mono text-slate-400">
                          {p.expiresAt ? p.expiresAt.slice(0, 10) : "长期有效"}
                        </div>
                      </td>
                      <td className="px-3 py-3 align-top">
                        <div className="flex flex-wrap items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => void handleCopy(`p-${p.code}`, fullPartnerUrl, "主推广链接")}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          >
                            {copyStatus[`p-${p.code}`] === "ok" ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            ?partner= 链接
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopy(`i-${p.code}`, fullInviteUrl, "短邀请链接")}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          >
                            {copyStatus[`i-${p.code}`] === "ok" ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            ?invite= 链接
                          </button>
                          <button
                            type="button"
                            onClick={() => void handleCopy(`c-${p.code}`, p.inviteCode, "邀请码")}
                            className="inline-flex items-center gap-1 rounded-md border border-slate-200 bg-white px-2 py-1 font-mono text-[11px] font-medium text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
                          >
                            {copyStatus[`c-${p.code}`] === "ok" ? (
                              <Check className="h-3 w-3 text-emerald-600" />
                            ) : (
                              <Copy className="h-3 w-3" />
                            )}
                            {p.inviteCode}
                          </button>
                        </div>
                      </td>
                      <td className="px-4 py-3 text-right align-top">
                        <div className="inline-flex items-center gap-1.5">
                          <button
                            type="button"
                            onClick={() => setSelectedCode(p.code)}
                            className={`inline-flex items-center gap-1 rounded-lg px-2.5 py-1 text-[11.5px] font-semibold transition-colors ${
                              isSelected
                                ? "bg-blue-600 text-white"
                                : "border border-blue-200 bg-blue-50/70 text-blue-700 hover:bg-blue-100 dark:border-blue-800 dark:bg-blue-950/40 dark:text-blue-300"
                            }`}
                          >
                            <FileSpreadsheet className="h-3 w-3" />
                            月结单
                          </button>
                          <button
                            type="button"
                            onClick={() => startEdit(p)}
                            title="编辑"
                            className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                          >
                            <Edit3 className="h-3.5 w-3.5" />
                          </button>
                          {p.status !== "revoked" && (
                            <button
                              type="button"
                              disabled={toggleStatusMut.isPending}
                              onClick={() => toggleStatusMut.mutate(p)}
                              title={p.status === "active" ? "暂停新归因" : "恢复启用"}
                              className="rounded-lg border border-slate-200 bg-white p-1 text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
                            >
                              {p.status === "active" ? (
                                <PauseCircle className="h-3.5 w-3.5 text-amber-600" />
                              ) : (
                                <PlayCircle className="h-3.5 w-3.5 text-emerald-600" />
                              )}
                            </button>
                          )}
                        </div>
                      </td>
                    </tr>
                  );
                })}
              </tbody>
            </table>
          </div>
        )}
      </div>

      {/* Monthly Statement Panel */}
      {selectedCode && (
        <div className="rounded-2xl border border-slate-200 bg-white p-4 shadow-xs dark:border-slate-800 dark:bg-slate-900">
          <div className="flex flex-wrap items-center justify-between gap-3 border-b border-slate-100 pb-3 dark:border-slate-800">
            <div className="flex items-center gap-2">
              <Users className="h-4 w-4 text-blue-600" />
              <h3 className="text-sm font-bold text-slate-900 dark:text-white">
                月度对账单 · <span className="font-mono">{selectedCode}</span>
              </h3>
              {statementQ.data && (
                <span className="text-xs text-slate-500">
                  {statementQ.data.partner.displayName}（北京时间自然月）
                </span>
              )}
            </div>
            <div className="flex items-center gap-2">
              <input
                type="month"
                value={statementMonth}
                onChange={(e) => setStatementMonth(e.target.value)}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1 font-mono text-xs text-slate-900 focus:border-blue-500 focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
              />
              <button
                type="button"
                disabled={!statementQ.data}
                onClick={() => void copyStatementSummary()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2.5 py-1 text-xs font-medium text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-200"
              >
                <Copy className="h-3.5 w-3.5" />
                复制对账文本
              </button>
              <button
                type="button"
                onClick={() => void statementQ.refetch()}
                className="inline-flex items-center gap-1 rounded-lg border border-slate-200 bg-white px-2 py-1 text-xs text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:bg-slate-950 dark:text-slate-300"
              >
                <RefreshCw className={`h-3.5 w-3.5 ${statementQ.isFetching ? "animate-spin" : ""}`} />
              </button>
            </div>
          </div>

          {statementQ.isLoading ? (
            <div className="py-8 text-center text-xs text-slate-500">正在核算月度账单…</div>
          ) : statementQ.isError ? (
            <div className="py-6 text-center text-xs text-rose-600">
              核算失败：{statementQ.error instanceof Error ? statementQ.error.message : "请重试"}
            </div>
          ) : statementQ.data ? (
            <div className="mt-4 space-y-4">
              {/* 4 Key Figures */}
              <div className="grid grid-cols-2 divide-y divide-slate-100 rounded-xl border border-slate-100 bg-slate-50/50 sm:grid-cols-4 sm:divide-x sm:divide-y-0 dark:divide-slate-800 dark:border-slate-800 dark:bg-slate-950/40">
                <div className="p-3">
                  <div className="text-[11px] text-slate-500">归因新客（本月 / 累计）</div>
                  <div className="mt-1 font-mono text-base font-bold text-slate-900 tnum dark:text-white">
                    +{statementQ.data.partner.newBoundUsersInMonth} /{" "}
                    {statementQ.data.partner.totalBoundUsers}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-500">已结付费净消耗</div>
                  <div className="mt-1 font-mono text-base font-bold text-slate-900 tnum dark:text-white">
                    {fmtCny(statementQ.data.summary.paidRevenueCny)}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-slate-400 tnum">
                    已核成本 {fmtCny(statementQ.data.summary.pricedRevenueCny)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-500">静态分档合计佣金</div>
                  <div className="mt-1 font-mono text-base font-bold text-emerald-700 tnum dark:text-emerald-400">
                    {fmtCny(
                      statementQ.data.summary.tierEstimatedCommissionCny ??
                        statementQ.data.summary.payableCommissionCny +
                          statementQ.data.summary.pendingCostAuditCommissionCny,
                    )}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-slate-400 tnum">
                    逐笔已核 {fmtCny(statementQ.data.summary.payableCommissionCny)}
                  </div>
                </div>
                <div className="p-3">
                  <div className="text-[11px] text-slate-500">其中待核逐笔进价</div>
                  <div className="mt-1 font-mono text-base font-bold text-amber-700 tnum dark:text-amber-400">
                    {fmtCny(statementQ.data.summary.pendingCostAuditCommissionCny)}
                  </div>
                  <div className="mt-0.5 text-[10.5px] text-slate-400 tnum">
                    未核进价单 {fmtCny(statementQ.data.summary.unpricedRevenueCny)}
                  </div>
                </div>
              </div>

              {/* Deduction & Unmapped Audit Notice */}
              <div className="flex flex-wrap items-center justify-between gap-2 rounded-lg border border-slate-200/80 bg-slate-50/70 px-3 py-2 text-[11.5px] text-slate-600 dark:border-slate-800 dark:bg-slate-950/60 dark:text-slate-300">
                <span>
                  结算复核参考：人工赠额{" "}
                  <strong className="font-mono">{fmtCny(statementQ.data.deductionAudit.adminCreditCny)}</strong>
                  {" · "}人工扣减{" "}
                  <strong className="font-mono">{fmtCny(statementQ.data.deductionAudit.adminDebitCny)}</strong>
                  {" · "}退款{" "}
                  <strong className="font-mono">{fmtCny(statementQ.data.deductionAudit.usageRefundCny)}</strong>
                </span>
                <span className="text-[11px] text-slate-400">
                  {statementQ.data.deductionAudit.note}
                </span>
              </div>

              {statementQ.data.unmappedModels.length > 0 && (
                <div className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50/70 px-3 py-2 text-xs text-amber-800 dark:border-amber-800/70 dark:bg-amber-950/30 dark:text-amber-300">
                  <AlertTriangle className="h-4 w-4 shrink-0" />
                  <span>
                    以下模型尚未配置分档（当前按 0% 计提）：
                    <code className="ml-1 font-mono">{statementQ.data.unmappedModels.join(", ")}</code>
                  </span>
                </div>
              )}

              {/* Per-Model Breakdown Table */}
              {statementQ.data.breakdown.length === 0 ? (
                <div className="py-6 text-center text-xs text-slate-500">
                  {statementQ.data.month} 暂无归因新客的已结算付费消耗。
                </div>
              ) : (
                <div className="overflow-x-auto">
                  <table className="w-full text-left text-xs">
                    <thead className="border-b border-slate-100 text-[11px] font-semibold text-slate-500 dark:border-slate-800 dark:text-slate-400">
                      <tr>
                        <th className="py-2 pr-3">模型</th>
                        <th className="px-2 py-2">分档</th>
                        <th className="px-2 py-2 text-right">分成比例</th>
                        <th className="px-2 py-2 text-right">笔数 / 人数</th>
                        <th className="px-2 py-2 text-right">净实付</th>
                        <th className="px-2 py-2 text-right">可结佣金</th>
                        <th className="py-2 pl-2 text-right">待核挂账</th>
                      </tr>
                    </thead>
                    <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                      {statementQ.data.breakdown.map((row) => (
                        <tr key={`${row.modelId}:${row.tier}`}>
                          <td className="py-2 pr-3 font-mono text-[11.5px] text-slate-900 dark:text-white">
                            {row.modelId}
                          </td>
                          <td className="px-2 py-2 text-slate-600 dark:text-slate-300">
                            {TIER_LABELS[row.tier] || row.tier}
                          </td>
                          <td className="px-2 py-2 text-right font-mono tnum">
                            {fmtPct(row.commissionBps)}
                          </td>
                          <td className="px-2 py-2 text-right font-mono text-slate-600 tnum dark:text-slate-300">
                            {row.settledOrders} / {row.activePayingUsers}
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-medium tnum">
                            {fmtCny(row.paidRevenueCny)}
                          </td>
                          <td className="px-2 py-2 text-right font-mono font-semibold text-emerald-700 tnum dark:text-emerald-400">
                            {fmtCny(row.payableCommissionCny)}
                          </td>
                          <td className="py-2 pl-2 text-right font-mono text-amber-700 tnum dark:text-amber-400">
                            {fmtCny(row.pendingCostAuditCommissionCny)}
                          </td>
                        </tr>
                      ))}
                    </tbody>
                  </table>
                </div>
              )}
            </div>
          ) : null}
        </div>
      )}

      {/* Collapsible Per-Model Commission Tiers Management */}
      <div className="rounded-2xl border border-slate-200 bg-white shadow-xs dark:border-slate-800 dark:bg-slate-900">
        <button
          type="button"
          onClick={() => setTiersOpen((o) => !o)}
          className="flex w-full items-center justify-between px-4 py-3 text-left text-xs font-semibold text-slate-700 hover:bg-slate-50/70 dark:text-slate-200 dark:hover:bg-slate-800/40"
        >
          <span className="inline-flex items-center gap-2">
            <SlidersHorizontal className="h-3.5 w-3.5 text-slate-500" />
            <span>模型分佣档位配置（防低价倒挂 · 可实时调整各模型比例）</span>
          </span>
          {tiersOpen ? <ChevronUp className="h-4 w-4 text-slate-400" /> : <ChevronDown className="h-4 w-4 text-slate-400" />}
        </button>

        {tiersOpen && (
          <div className="space-y-3 border-t border-slate-100 p-4 text-xs dark:border-slate-800">
            <form
              onSubmit={(e) => {
                e.preventDefault();
                if (!tierModelId.trim()) {
                  notify("err", "请填写模型 ID");
                  return;
                }
                saveTierMut.mutate();
              }}
              className="grid grid-cols-1 gap-2 sm:grid-cols-12"
            >
              <input
                type="text"
                value={tierModelId}
                onChange={(e) => setTierModelId(e.target.value)}
                placeholder="模型 ID（如 gpt-6.3-astra）"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs sm:col-span-4 dark:border-slate-700 dark:bg-slate-950"
              />
              <select
                value={tierLevel}
                onChange={(e) => {
                  const next = e.target.value as GatewayPartnerTierItem["tier"];
                  setTierLevel(next);
                  if (next === "excluded") setTierPct("0");
                }}
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
              >
                <option value="high">高毛利档</option>
                <option value="mid">中毛利档</option>
                <option value="thin">薄利档</option>
                <option value="excluded">成本直供(0%)</option>
              </select>
              <input
                type="number"
                step="0.5"
                min={0}
                max={30}
                disabled={tierLevel === "excluded"}
                value={tierPct}
                onChange={(e) => setTierPct(e.target.value)}
                placeholder="比例%"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 font-mono text-xs disabled:opacity-50 sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
              />
              <input
                type="text"
                value={tierNote}
                onChange={(e) => setTierNote(e.target.value)}
                placeholder="备注（可选）"
                className="rounded-lg border border-slate-200 bg-white px-2.5 py-1.5 text-xs sm:col-span-2 dark:border-slate-700 dark:bg-slate-950"
              />
              <button
                type="submit"
                disabled={saveTierMut.isPending}
                className="rounded-lg bg-slate-900 px-3 py-1.5 text-xs font-semibold text-white hover:bg-slate-800 disabled:opacity-50 sm:col-span-2 dark:bg-blue-600"
              >
                {saveTierMut.isPending ? "保存…" : "保存分档"}
              </button>
            </form>

            {tiersQ.isLoading ? (
              <div className="py-4 text-center text-slate-500">正在读取分档配置…</div>
            ) : (
              <div className="max-h-[300px] overflow-y-auto">
                <table className="w-full text-left text-xs">
                  <thead className="sticky top-0 bg-slate-50 text-[11px] font-semibold text-slate-500 dark:bg-slate-950 dark:text-slate-400">
                    <tr>
                      <th className="py-1.5 pr-2">模型 ID</th>
                      <th className="px-2 py-1.5">分档</th>
                      <th className="px-2 py-1.5 text-right">分成比例</th>
                      <th className="px-2 py-1.5">备注</th>
                      <th className="py-1.5 pl-2 text-right">快速编辑</th>
                    </tr>
                  </thead>
                  <tbody className="divide-y divide-slate-100 dark:divide-slate-800">
                    {(tiersQ.data?.tiers ?? []).map((t) => (
                      <tr key={t.modelId} className="hover:bg-slate-50/60 dark:hover:bg-slate-800/30">
                        <td className="py-1.5 pr-2 font-mono text-[11.5px] text-slate-900 dark:text-white">{t.modelId}</td>
                        <td className="px-2 py-1.5 text-slate-600 dark:text-slate-300">{TIER_LABELS[t.tier] || t.tier}</td>
                        <td className="px-2 py-1.5 text-right font-mono font-semibold tnum">{fmtPct(t.commissionBps)}</td>
                        <td className="px-2 py-1.5 text-[11px] text-slate-400">{t.note || "—"}</td>
                        <td className="py-1.5 pl-2 text-right">
                          <button
                            type="button"
                            onClick={() => {
                              setTierModelId(t.modelId);
                              setTierLevel(t.tier);
                              setTierPct(String(t.commissionBps / 100));
                              setTierNote(t.note || "");
                            }}
                            className="text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                          >
                            载入修改
                          </button>
                        </td>
                      </tr>
                    ))}
                  </tbody>
                </table>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
