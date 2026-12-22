import { useEffect, useMemo, useState } from "react";
import { useMutation, useQuery, useQueryClient } from "@tanstack/react-query";
import { Link } from "wouter";
import {
  AlertCircle,
  Bell,
  Check,
  Copy,
  Database,
  ExternalLink,
  Inbox,
  Loader2,
  RefreshCw,
  Search,
  X,
} from "lucide-react";
import {
  ApiError,
  backfillAdminInboxKv,
  fetchAdminInbox,
  fetchAdminInboxDetail,
  patchAdminInboxItem,
  retryAdminInboxNotify,
  type AdminInboxBackfillResponse,
  type AdminInboxItem,
  type AdminInboxNotification,
  type AdminInboxSource,
} from "../lib/api";

export interface AdminInboxTabProps {
  secret: string;
  notify: (tone: "ok" | "err", text: string) => void;
  initialSource?: "all" | AdminInboxSource;
  initialItemId?: string | null;
  onSelectItemId?: (id: string | null) => void;
}

type SourceFilter = "all" | AdminInboxSource;
type StatusFilter = "all" | "pending" | "in_progress" | "done" | "rejected";

const SOURCE_TABS: Array<{ id: SourceFilter; label: string }> = [
  { id: "all", label: "全部" },
  { id: "submit", label: "站长工单" },
  { id: "inquiry", label: "企业咨询" },
];

const STATUS_TABS: Array<{ id: StatusFilter; label: string }> = [
  { id: "pending", label: "待处理" },
  { id: "in_progress", label: "处理中" },
  { id: "done", label: "已完成" },
  { id: "rejected", label: "已驳回" },
  { id: "all", label: "全部" },
];

const INQUIRY_KIND_LABELS: Record<string, string> = {
  enterprise: "企业采购",
  business: "认证合作",
  whitelist: "申诉复核",
  subscription: "历史订阅",
};

const EVENT_LABELS: Record<string, string> = {
  created: "收到来件",
  imported: "历史补录",
  triaged: "开始处理",
  applied: "标记已完成",
  rejected: "已驳回",
  reopened: "重新打开",
  contacted: "标记已跟进",
  closed: "关闭归档",
  note: "更新记录",
};

function formatKindLabel(source: AdminInboxSource, kind: string): string {
  if (source === "inquiry") {
    return INQUIRY_KIND_LABELS[kind] ?? kind;
  }
  return kind;
}

function formatStatusMeta(status: string): { label: string; cls: string } {
  switch (status) {
    case "queued":
    case "new":
      return {
        label: "待处理",
        cls: "bg-amber-50 text-amber-800 dark:bg-amber-950/60 dark:text-amber-300",
      };
    case "triaged":
      return {
        label: "处理中",
        cls: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
      };
    case "contacted":
      return {
        label: "已跟进",
        cls: "bg-blue-50 text-blue-700 dark:bg-blue-950/60 dark:text-blue-300",
      };
    case "applied":
      return {
        label: "已完成",
        cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      };
    case "closed":
      return {
        label: "已关闭",
        cls: "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300",
      };
    case "rejected":
      return {
        label: "已驳回",
        cls: "bg-rose-50 text-rose-700 dark:bg-rose-950/60 dark:text-rose-300",
      };
    default:
      return {
        label: status,
        cls: "bg-slate-100 text-slate-600 dark:bg-slate-800 dark:text-slate-300",
      };
  }
}

function formatNotifyMeta(
  notif: AdminInboxNotification | null | undefined,
  importBatch?: string | null,
): { label: string; cls: string } {
  if (!notif) {
    return {
      label: importBatch ? "历史补录未外发" : "未发送提醒",
      cls: "text-slate-400 dark:text-slate-500",
    };
  }
  if (notif.status === "sent") {
    return {
      label: "已送达",
      cls: "text-emerald-700 dark:text-emerald-400",
    };
  }
  if (notif.status === "unconfigured") {
    return {
      label: "未配置提醒",
      cls: "text-amber-700 dark:text-amber-300",
    };
  }
  if (notif.status === "failed") {
    return {
      label: "发送失败",
      cls: "text-rose-700 dark:text-rose-400",
    };
  }
  return {
    label: "待发送",
    cls: "text-slate-500 dark:text-slate-400",
  };
}

function formatTime(iso: string | null | undefined): string {
  if (!iso) return "—";
  const d = new Date(iso);
  if (Number.isNaN(d.getTime())) return iso;
  return d.toLocaleString("zh-CN", {
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  });
}

export function AdminInboxTab({
  secret,
  notify,
  initialSource = "all",
  initialItemId = null,
  onSelectItemId,
}: AdminInboxTabProps) {
  const qc = useQueryClient();

  const [source, setSource] = useState<SourceFilter>(initialSource);
  const [statusFilter, setStatusFilter] = useState<StatusFilter>(initialItemId ? "all" : "pending");
  const [searchInput, setSearchInput] = useState("");
  const [searchQ, setSearchQ] = useState("");
  const [selectedId, setSelectedId] = useState<string | null>(initialItemId);

  const [extraItems, setExtraItems] = useState<AdminInboxItem[]>([]);
  const [nextCursor, setNextCursor] = useState<string | null>(null);
  const [loadingMore, setLoadingMore] = useState(false);

  const [backfillReport, setBackfillReport] = useState<AdminInboxBackfillResponse | null>(null);
  const [showAnomalies, setShowAnomalies] = useState(false);

  // Detail action inputs
  const [assigneeInput, setAssigneeInput] = useState("");
  const [reasonInput, setReasonInput] = useState("");
  const [evidenceInput, setEvidenceInput] = useState("");
  const [conflictHint, setConflictHint] = useState<string | null>(null);
  const [copiedContact, setCopiedContact] = useState(false);

  useEffect(() => {
    setSource(initialSource);
  }, [initialSource]);

  useEffect(() => {
    if (initialItemId) {
      setSelectedId(initialItemId);
      setStatusFilter("all");
    }
  }, [initialItemId]);

  useEffect(() => {
    const t = window.setTimeout(() => setSearchQ(searchInput.trim()), 200);
    return () => window.clearTimeout(t);
  }, [searchInput]);

  useEffect(() => {
    setExtraItems([]);
    setNextCursor(null);
  }, [source, statusFilter, searchQ]);

  const listQ = useQuery({
    queryKey: ["admin-inbox", secret, source, statusFilter, searchQ],
    queryFn: () =>
      fetchAdminInbox(secret, {
        source,
        status: statusFilter,
        q: searchQ || undefined,
        limit: 50,
      }),
    enabled: Boolean(secret),
  });

  useEffect(() => {
    if (listQ.data) {
      setExtraItems([]);
      setNextCursor(listQ.data.nextCursor);
    }
  }, [listQ.data]);

  const items = useMemo(() => {
    const firstPage = listQ.data?.items ?? [];
    if (extraItems.length === 0) return firstPage;
    const seen = new Set(firstPage.map((i) => i.id));
    return [...firstPage, ...extraItems.filter((i) => !seen.has(i.id))];
  }, [listQ.data?.items, extraItems]);

  const detailQ = useQuery({
    queryKey: ["admin-inbox-detail", secret, selectedId],
    queryFn: () => fetchAdminInboxDetail(secret, selectedId!),
    enabled: Boolean(secret) && Boolean(selectedId),
    retry: false,
  });

  useEffect(() => {
    if (detailQ.data?.item) {
      setAssigneeInput(detailQ.data.item.assignee || "");
      setEvidenceInput(detailQ.data.item.evidenceRef || "");
      setReasonInput("");
      setCopiedContact(false);
    }
  }, [detailQ.data?.item.id, detailQ.data?.item.revision]);

  const selectItem = (id: string | null) => {
    setSelectedId(id);
    setConflictHint(null);
    onSelectItemId?.(id);
  };

  const refreshInbox = () => {
    void qc.invalidateQueries({ queryKey: ["admin-inbox"] });
    void qc.invalidateQueries({ queryKey: ["admin-inbox-summary"] });
    if (selectedId) {
      void qc.invalidateQueries({ queryKey: ["admin-inbox-detail", secret, selectedId] });
    }
  };

  const handleLoadMore = async () => {
    if (!nextCursor || loadingMore) return;
    setLoadingMore(true);
    try {
      const res = await fetchAdminInbox(secret, {
        source,
        status: statusFilter,
        q: searchQ || undefined,
        limit: 50,
        cursor: nextCursor,
      });
      setExtraItems((prev) => [...prev, ...res.items]);
      setNextCursor(res.nextCursor);
    } catch (err) {
      notify("err", err instanceof Error ? err.message : "加载更多失败");
    } finally {
      setLoadingMore(false);
    }
  };

  const transitionMut = useMutation({
    mutationFn: (payload: {
      id: string;
      status: string;
      expectedRevision: number;
      reason?: string;
      evidenceRef?: string;
      assignee?: string;
    }) =>
      patchAdminInboxItem(secret, payload.id, {
        status: payload.status,
        expectedRevision: payload.expectedRevision,
        reason: payload.reason,
        evidenceRef: payload.evidenceRef,
        assignee: payload.assignee,
      }),
    onSuccess: (res) => {
      setConflictHint(null);
      setReasonInput("");
      qc.setQueryData(["admin-inbox-detail", secret, res.item.id], {
        ok: true,
        item: res.item,
        events: res.events,
        notifications: res.notifications,
      });
      void qc.invalidateQueries({ queryKey: ["admin-inbox"] });
      void qc.invalidateQueries({ queryKey: ["admin-inbox-summary"] });
      notify("ok", `已更新 ${res.item.externalId} 状态为「${formatStatusMeta(res.item.status).label}」`);
    },
    onError: (err) => {
      if (err instanceof ApiError && err.status === 409) {
        setConflictHint("这条来件已被其他操作更新，已自动刷新最新状态，请核对后再操作。");
        refreshInbox();
        return;
      }
      notify("err", err instanceof Error ? err.message : "状态更新失败");
    },
  });

  const retryNotifyMut = useMutation({
    mutationFn: (id: string) => retryAdminInboxNotify(secret, id),
    onSuccess: (res) => {
      refreshInbox();
      if (res.alreadySent) {
        notify("ok", "该条提醒已送达，无需重复发送");
      } else if (res.delivered) {
        notify("ok", "提醒已重新送达");
      } else if (res.notification.status === "unconfigured") {
        notify("err", "尚未配置收件箱提醒地址，当前仅保存在后台");
      } else {
        notify("err", `提醒重试失败：${res.notification.errorCode || "目标未接受"}`);
      }
    },
    onError: (err) => {
      notify("err", err instanceof Error ? err.message : "重试提醒失败");
    },
  });

  const backfillMut = useMutation({
    mutationFn: () => backfillAdminInboxKv(secret),
    onSuccess: (res) => {
      setBackfillReport(res);
      setShowAnomalies(false);
      refreshInbox();
      notify("ok", `对账完成：扫描去重 ${res.dedupedTotal} 条，本次新增 ${res.inserted} 条`);
    },
    onError: (err) => {
      notify("err", err instanceof Error ? err.message : "历史补录对账失败");
    },
  });

  const handleCopyContact = async (text: string) => {
    try {
      await navigator.clipboard.writeText(text);
      setCopiedContact(true);
      window.setTimeout(() => setCopiedContact(false), 1800);
    } catch {
      notify("err", "复制失败，请手动选中联系方式复制");
    }
  };

  const counts = listQ.data?.counts;
  const openTotal = counts ? counts.pendingSubmit + counts.pendingInquiry : 0;
  const activeDetail = detailQ.data;
  const activeItem = activeDetail?.item ?? null;
  const latestNotif = activeDetail?.notifications[0] ?? activeItem?.latestNotification ?? null;

  const submitTransition = (nextStatus: string, requireReason = false) => {
    if (!activeItem) return;
    const cleanReason = reasonInput.trim();
    if (requireReason && !cleanReason) {
      notify("err", "重新打开已结案来件必须填写处理说明");
      return;
    }
    transitionMut.mutate({
      id: activeItem.id,
      status: nextStatus,
      expectedRevision: activeItem.revision,
      reason: cleanReason || undefined,
      evidenceRef: evidenceInput.trim(),
      assignee: assigneeInput.trim(),
    });
  };

  return (
    <div className="border-y border-slate-200 bg-white dark:border-slate-800 dark:bg-slate-900">
      {/* Toolbar */}
      <div className="space-y-3 border-b border-slate-200 px-4 py-3.5 dark:border-slate-800">
        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1.5">
            {SOURCE_TABS.map((tab) => {
              const badgeCount =
                tab.id === "all"
                  ? openTotal
                  : tab.id === "submit"
                    ? counts?.pendingSubmit ?? 0
                    : counts?.pendingInquiry ?? 0;
              return (
                <button
                  key={tab.id}
                  type="button"
                  onClick={() => setSource(tab.id)}
                  className={`inline-flex items-center gap-1.5 rounded-lg px-3 py-1.5 text-xs font-semibold transition-colors ${
                    source === tab.id
                      ? "bg-slate-900 text-white dark:bg-blue-600"
                      : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                  }`}
                >
                  <span>{tab.label}</span>
                  {badgeCount > 0 && (
                    <span className="rounded-full bg-black/15 px-1.5 py-0.2 text-[10.5px] tnum dark:bg-white/15">
                      {badgeCount}
                    </span>
                  )}
                </button>
              );
            })}

            {counts && counts.failedOutbox > 0 && (
              <span className="ml-1 inline-flex items-center gap-1 rounded-md bg-rose-50 px-2 py-1 text-[11px] font-semibold text-rose-700 tnum dark:bg-rose-950/60 dark:text-rose-300">
                <Bell className="h-3 w-3" />
                提醒失败 {counts.failedOutbox}
              </span>
            )}
          </div>

          <div className="flex flex-wrap items-center gap-2">
            <button
              type="button"
              disabled={backfillMut.isPending}
              onClick={() => backfillMut.mutate()}
              className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 py-1.5 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:bg-slate-800"
            >
              {backfillMut.isPending ? (
                <Loader2 className="h-3.5 w-3.5 animate-spin" />
              ) : (
                <Database className="h-3.5 w-3.5" />
              )}
              {backfillMut.isPending ? "正在补录对账…" : "从历史 KV 补录对账"}
            </button>
            <button
              type="button"
              disabled={listQ.isFetching}
              onClick={refreshInbox}
              className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300 dark:hover:bg-slate-800"
            >
              <RefreshCw className={`h-3.5 w-3.5 ${listQ.isFetching ? "animate-spin" : ""}`} />
              刷新
            </button>
          </div>
        </div>

        <div className="flex flex-wrap items-center justify-between gap-3">
          <div className="flex flex-wrap items-center gap-1">
            {STATUS_TABS.map((st) => (
              <button
                key={st.id}
                type="button"
                onClick={() => setStatusFilter(st.id)}
                className={`rounded-lg px-2.5 py-1 text-xs font-medium transition-colors ${
                  statusFilter === st.id
                    ? "bg-blue-600 text-white"
                    : "text-slate-600 hover:bg-slate-100 dark:text-slate-300 dark:hover:bg-slate-800"
                }`}
              >
                {st.label}
              </button>
            ))}
          </div>

          <div className="relative min-w-[220px] flex-1 sm:max-w-xs">
            <Search className="pointer-events-none absolute left-2.5 top-1/2 h-3.5 w-3.5 -translate-y-1/2 text-slate-400" />
            <input
              type="text"
              value={searchInput}
              onChange={(e) => setSearchInput(e.target.value)}
              placeholder="搜编号、域名、联系方式或说明…"
              className="w-full rounded-lg border border-slate-200 bg-slate-50/70 py-1.5 pl-8 pr-7 text-xs text-slate-800 focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-slate-100"
            />
            {searchInput && (
              <button
                type="button"
                onClick={() => {
                  setSearchInput("");
                  setSearchQ("");
                }}
                aria-label="清空搜索"
                className="absolute right-2 top-1/2 -translate-y-1/2 text-slate-400 hover:text-slate-600"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            )}
          </div>
        </div>

        {/* Reconciliation Summary Strip */}
        {backfillReport && (
          <div className="border-t border-slate-100 pt-2.5 text-xs text-slate-600 dark:border-slate-800 dark:text-slate-300">
            <div className="flex flex-wrap items-center justify-between gap-2">
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1 tnum">
                <span className="font-semibold text-slate-900 dark:text-white">对账完成</span>
                <span>站长原键 {backfillReport.rawSubmit}</span>
                <span>咨询单条 {backfillReport.rawInquiryItems}</span>
                <span>咨询旧表 {backfillReport.rawInquiryList}</span>
                <span>去重总计 {backfillReport.dedupedTotal}</span>
                <span className="font-semibold text-emerald-700 dark:text-emerald-400">
                  本次新增 {backfillReport.inserted}
                </span>
                <span>已存在 {backfillReport.alreadyExisted}</span>
                {backfillReport.anomalies.length > 0 && (
                  <button
                    type="button"
                    onClick={() => setShowAnomalies((v) => !v)}
                    className="font-semibold text-rose-700 underline dark:text-rose-400"
                  >
                    异常 {backfillReport.anomalies.length} 条
                  </button>
                )}
              </div>
              <button
                type="button"
                onClick={() => setBackfillReport(null)}
                className="text-slate-400 hover:text-slate-600"
                aria-label="收起对账结果"
              >
                <X className="h-3.5 w-3.5" />
              </button>
            </div>
            {showAnomalies && backfillReport.anomalies.length > 0 && (
              <ul className="mt-2 space-y-1 border-t border-slate-100 pt-2 font-mono text-[11px] text-rose-700 dark:border-slate-800 dark:text-rose-300">
                {backfillReport.anomalies.map((a, idx) => (
                  <li key={`${a.key}-${idx}`}>
                    [{a.source}] {a.key} — {a.reason}
                  </li>
                ))}
              </ul>
            )}
          </div>
        )}
      </div>

      {/* Body: Flat Split List + Detail Pane */}
      <div className="grid grid-cols-1 lg:grid-cols-12 lg:divide-x lg:divide-slate-200 dark:lg:divide-slate-800">
        {/* Left List */}
        <div className={selectedId ? "lg:col-span-6" : "lg:col-span-12"}>
          {listQ.isError ? (
            <div className="flex items-center justify-between gap-3 px-4 py-6 text-xs text-rose-700 dark:text-rose-300">
              <span>收件箱加载失败：{listQ.error instanceof Error ? listQ.error.message : "请稍后重试"}</span>
              <button
                type="button"
                onClick={() => void listQ.refetch()}
                className="rounded-lg border border-rose-200 px-2.5 py-1 font-semibold dark:border-rose-800"
              >
                重试
              </button>
            </div>
          ) : listQ.isLoading ? (
            <div className="flex items-center justify-center gap-2 py-14 text-xs text-slate-500">
              <Loader2 className="h-4 w-4 animate-spin" />
              正在加载收件箱…
            </div>
          ) : items.length === 0 ? (
            <div className="flex flex-col items-center justify-center gap-1.5 py-14 text-xs text-slate-500">
              <Inbox className="h-5 w-5 text-slate-300 dark:text-slate-600" />
              <span>当前筛选条件下没有来件</span>
            </div>
          ) : (
            <>
              <div className="divide-y divide-slate-100 dark:divide-slate-800">
                {items.map((item) => {
                  const stMeta = formatStatusMeta(item.status);
                  const notifMeta = formatNotifyMeta(item.latestNotification, item.importBatch);
                  const isSelected = selectedId === item.id || selectedId === item.externalId;
                  return (
                    <button
                      key={item.id}
                      type="button"
                      onClick={() => selectItem(item.id)}
                      className={`block w-full px-4 py-3 text-left transition-colors ${
                        isSelected
                          ? "bg-blue-50/60 dark:bg-blue-950/30"
                          : "hover:bg-slate-50/80 dark:hover:bg-slate-800/40"
                      }`}
                    >
                      <div className="flex flex-wrap items-center justify-between gap-2">
                        <div className="flex flex-wrap items-center gap-1.5 text-xs">
                          <span
                            className={`rounded px-1.5 py-0.5 text-[10.5px] font-semibold ${
                              item.source === "inquiry"
                                ? "bg-indigo-50 text-indigo-700 dark:bg-indigo-950/60 dark:text-indigo-300"
                                : "bg-slate-100 text-slate-700 dark:bg-slate-800 dark:text-slate-200"
                            }`}
                          >
                            {item.source === "inquiry" ? "企业咨询" : "站长工单"}
                          </span>
                          <span className="font-semibold text-slate-900 dark:text-white">
                            {formatKindLabel(item.source, item.kind)}
                          </span>
                          {item.domain && (
                            <span className="font-mono text-[11.5px] text-slate-600 dark:text-slate-300">
                              {item.domain}
                            </span>
                          )}
                          {!item.domain && item.organization && (
                            <span className="text-[11.5px] text-slate-600 dark:text-slate-300">
                              {item.organization}
                            </span>
                          )}
                        </div>
                        <div className="flex items-center gap-2 text-[11px]">
                          <span className={`rounded px-1.5 py-0.5 font-semibold ${stMeta.cls}`}>
                            {stMeta.label}
                          </span>
                          <span className="font-mono text-slate-400 tnum">{formatTime(item.createdAt)}</span>
                        </div>
                      </div>

                      <div className="mt-1.5 flex flex-wrap items-center justify-between gap-2 text-[11.5px]">
                        <span className="truncate text-slate-500 dark:text-slate-400">
                          {item.note || item.contact || item.externalId}
                        </span>
                        <div className="flex shrink-0 items-center gap-2 text-[11px]">
                          {item.assignee && (
                            <span className="text-slate-500 dark:text-slate-400">负责人：{item.assignee}</span>
                          )}
                          <span className={`font-medium ${notifMeta.cls}`}>{notifMeta.label}</span>
                          <span className="font-mono text-slate-400">{item.externalId}</span>
                        </div>
                      </div>
                    </button>
                  );
                })}
              </div>

              {nextCursor && (
                <div className="border-t border-slate-100 px-4 py-3 text-center dark:border-slate-800">
                  <button
                    type="button"
                    disabled={loadingMore}
                    onClick={() => void handleLoadMore()}
                    className="inline-flex items-center gap-1.5 rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                  >
                    {loadingMore && <Loader2 className="h-3.5 w-3.5 animate-spin" />}
                    {loadingMore ? "正在加载…" : "加载更多"}
                  </button>
                </div>
              )}
            </>
          )}
        </div>

        {/* Right Detail Pane */}
        {selectedId && (
          <div className="border-t border-slate-200 lg:col-span-6 lg:border-t-0 dark:border-slate-800">
            {detailQ.isLoading ? (
              <div className="flex items-center justify-center gap-2 py-16 text-xs text-slate-500">
                <Loader2 className="h-4 w-4 animate-spin" />
                正在加载来件详情…
              </div>
            ) : detailQ.isError || !activeDetail || !activeItem ? (
              <div className="flex items-center justify-between px-4 py-6 text-xs text-rose-700 dark:text-rose-300">
                <span>
                  {detailQ.error instanceof Error ? detailQ.error.message : "未找到该条来件"}
                </span>
                <button
                  type="button"
                  onClick={() => selectItem(null)}
                  className="rounded-lg border border-slate-200 px-2.5 py-1 text-slate-600 dark:border-slate-700 dark:text-slate-300"
                >
                  关闭
                </button>
              </div>
            ) : (
              <div className="divide-y divide-slate-100 text-xs dark:divide-slate-800">
                {/* Detail Header */}
                <div className="flex items-start justify-between gap-3 px-4 py-3.5">
                  <div className="min-w-0">
                    <div className="flex flex-wrap items-center gap-2">
                      <span className="font-mono text-xs font-bold text-slate-900 dark:text-white">
                        {activeItem.externalId}
                      </span>
                      <span className={`rounded px-1.5 py-0.5 text-[11px] font-semibold ${formatStatusMeta(activeItem.status).cls}`}>
                        {formatStatusMeta(activeItem.status).label}
                      </span>
                      <span className="text-[11px] text-slate-500">
                        {activeItem.source === "inquiry" ? "企业咨询" : "站长工单"} ·{" "}
                        {formatKindLabel(activeItem.source, activeItem.kind)}
                      </span>
                    </div>
                    <div className="mt-1 text-[11px] text-slate-400 tnum">
                      收到时间：{formatTime(activeItem.createdAt)} · 最近更新：{formatTime(activeItem.updatedAt)}
                    </div>
                  </div>
                  <button
                    type="button"
                    onClick={() => selectItem(null)}
                    aria-label="关闭详情"
                    className="rounded-lg p-1 text-slate-400 hover:bg-slate-100 hover:text-slate-700 dark:hover:bg-slate-800"
                  >
                    <X className="h-4 w-4" />
                  </button>
                </div>

                {/* Fields */}
                <div className="space-y-2.5 px-4 py-3.5">
                  <dl className="grid grid-cols-1 gap-x-4 gap-y-2 sm:grid-cols-2">
                    {activeItem.domain && (
                      <div>
                        <dt className="text-[11px] text-slate-400">站点域名</dt>
                        <dd className="mt-0.5 flex items-center gap-2 font-mono font-semibold text-slate-900 dark:text-white">
                          <span>{activeItem.domain}</span>
                          <Link
                            href={`/site/${encodeURIComponent(activeItem.domain)}`}
                            className="inline-flex items-center gap-0.5 font-sans text-[11px] font-medium text-blue-600 hover:underline dark:text-blue-400"
                          >
                            档案 <ExternalLink className="h-3 w-3" />
                          </Link>
                        </dd>
                      </div>
                    )}
                    {activeItem.contact && (
                      <div>
                        <dt className="text-[11px] text-slate-400">联系方式</dt>
                        <dd className="mt-0.5 flex items-center gap-1.5 font-mono font-semibold text-slate-900 dark:text-white">
                          <span className="break-all">{activeItem.contact}</span>
                          <button
                            type="button"
                            onClick={() => void handleCopyContact(activeItem.contact)}
                            className="inline-flex shrink-0 items-center gap-0.5 rounded border border-slate-200 px-1.5 py-0.5 font-sans text-[10.5px] font-medium text-slate-600 hover:bg-slate-50 dark:border-slate-700 dark:text-slate-300"
                          >
                            {copiedContact ? <Check className="h-3 w-3 text-emerald-600" /> : <Copy className="h-3 w-3" />}
                            {copiedContact ? "已复制" : "复制"}
                          </button>
                        </dd>
                      </div>
                    )}
                    {activeItem.organization && (
                      <div>
                        <dt className="text-[11px] text-slate-400">组织 / 公司</dt>
                        <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{activeItem.organization}</dd>
                      </div>
                    )}
                    {activeItem.pricingUrl && (
                      <div>
                        <dt className="text-[11px] text-slate-400">价格接口地址</dt>
                        <dd className="mt-0.5 break-all font-mono text-[11.5px] text-slate-700 dark:text-slate-300">
                          {activeItem.pricingUrl}
                        </dd>
                      </div>
                    )}
                    {activeItem.ratioClaim && (
                      <div>
                        <dt className="text-[11px] text-slate-400">自报充值比例（未核验）</dt>
                        <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{activeItem.ratioClaim}</dd>
                      </div>
                    )}
                    {activeItem.budget && (
                      <div>
                        <dt className="text-[11px] text-slate-400">月采购预算</dt>
                        <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{activeItem.budget}</dd>
                      </div>
                    )}
                    {activeItem.invoiceType && (
                      <div>
                        <dt className="text-[11px] text-slate-400">发票需求</dt>
                        <dd className="mt-0.5 text-slate-800 dark:text-slate-200">{activeItem.invoiceType}</dd>
                      </div>
                    )}
                    {activeItem.sourcePage && (
                      <div>
                        <dt className="text-[11px] text-slate-400">来源页面</dt>
                        <dd className="mt-0.5 font-mono text-slate-600 dark:text-slate-300">{activeItem.sourcePage}</dd>
                      </div>
                    )}
                    {activeItem.submitterUsername && (
                      <div>
                        <dt className="text-[11px] text-slate-400">提交账号</dt>
                        <dd className="mt-0.5 font-mono text-slate-700 dark:text-slate-300">
                          {activeItem.submitterUsername}
                        </dd>
                      </div>
                    )}
                    {activeItem.legacyKvKey && (
                      <div>
                        <dt className="text-[11px] text-slate-400">历史来源键</dt>
                        <dd className="mt-0.5 font-mono text-[11px] text-slate-500">
                          {activeItem.legacyKvKey}
                        </dd>
                      </div>
                    )}
                  </dl>

                  {activeItem.note && (
                    <div className="pt-1">
                      <div className="text-[11px] text-slate-400">来件说明</div>
                      <p className="mt-1 whitespace-pre-wrap break-words text-xs leading-relaxed text-slate-800 dark:text-slate-200">
                        {activeItem.note}
                      </p>
                    </div>
                  )}
                </div>

                {/* Notification Delivery Status */}
                <div className="flex flex-wrap items-center justify-between gap-2 px-4 py-3">
                  <div className="space-y-0.5">
                    <div className="flex items-center gap-2">
                      <span className="font-semibold text-slate-700 dark:text-slate-200">机器人提醒</span>
                      <span className={`font-semibold ${formatNotifyMeta(latestNotif, activeItem.importBatch).cls}`}>
                        {formatNotifyMeta(latestNotif, activeItem.importBatch).label}
                      </span>
                      {latestNotif && latestNotif.attempts > 0 && (
                        <span className="text-[11px] text-slate-400 tnum">
                          已尝试 {latestNotif.attempts} 次
                          {latestNotif.httpStatus > 0 ? ` · HTTP ${latestNotif.httpStatus}` : ""}
                        </span>
                      )}
                    </div>
                    {latestNotif?.errorCode && latestNotif.status !== "sent" && (
                      <div className="text-[11px] text-rose-600 dark:text-rose-400">
                        原因：{latestNotif.errorCode}
                      </div>
                    )}
                  </div>
                  <button
                    type="button"
                    disabled={retryNotifyMut.isPending || latestNotif?.status === "sent"}
                    onClick={() => retryNotifyMut.mutate(activeItem.id)}
                    className="inline-flex items-center gap-1 rounded-lg border border-slate-200 px-2.5 py-1 text-xs font-semibold text-slate-700 hover:bg-slate-50 disabled:opacity-45 dark:border-slate-700 dark:text-slate-200 dark:hover:bg-slate-800"
                  >
                    {retryNotifyMut.isPending ? (
                      <Loader2 className="h-3.5 w-3.5 animate-spin" />
                    ) : (
                      <Bell className="h-3.5 w-3.5" />
                    )}
                    {latestNotif?.status === "sent" ? "已送达" : "重试提醒"}
                  </button>
                </div>

                {/* Status Transition Controls (strictly workflow only — never edits prices or rates) */}
                <div className="space-y-3 px-4 py-3.5">
                  {conflictHint && (
                    <div
                      role="alert"
                      className="flex items-center gap-2 rounded-lg border border-amber-200 bg-amber-50 px-3 py-2 text-xs text-amber-800 dark:border-amber-900 dark:bg-amber-950/50 dark:text-amber-300"
                    >
                      <AlertCircle className="h-4 w-4 shrink-0" />
                      <span>{conflictHint}</span>
                    </div>
                  )}

                  <div className="grid grid-cols-1 gap-2.5 sm:grid-cols-2">
                    <label className="block">
                      <span className="text-[11px] font-medium text-slate-500">负责人</span>
                      <input
                        type="text"
                        maxLength={80}
                        value={assigneeInput}
                        onChange={(e) => setAssigneeInput(e.target.value)}
                        placeholder="填写跟进人"
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </label>
                    <label className="block">
                      <span className="text-[11px] font-medium text-slate-500">关联批次 / 凭据编号</span>
                      <input
                        type="text"
                        maxLength={200}
                        value={evidenceInput}
                        onChange={(e) => setEvidenceInput(e.target.value)}
                        placeholder="如发布批次号或回读记录"
                        className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 font-mono text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                      />
                    </label>
                  </div>

                  <label className="block">
                    <span className="text-[11px] font-medium text-slate-500">
                      处理说明
                      {(activeItem.status === "applied" ||
                        activeItem.status === "rejected" ||
                        activeItem.status === "closed") && (
                        <span className="ml-1 text-rose-500">（重新打开时必填）</span>
                      )}
                    </span>
                    <textarea
                      rows={2}
                      maxLength={500}
                      value={reasonInput}
                      onChange={(e) => setReasonInput(e.target.value)}
                      placeholder="记录核实结果、驳回原因或重新打开说明"
                      className="mt-1 w-full rounded-lg border border-slate-200 bg-slate-50/70 px-2.5 py-1.5 text-xs focus:border-blue-500 focus:bg-white focus:outline-none dark:border-slate-700 dark:bg-slate-950 dark:text-white"
                    />
                  </label>

                  <div className="flex flex-wrap items-center gap-2">
                    {activeItem.source === "submit" ? (
                      <>
                        {activeItem.status === "queued" && (
                          <>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("triaged")}
                              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              开始处理
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("applied")}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              标记已完成
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("rejected")}
                              className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"
                            >
                              驳回
                            </button>
                          </>
                        )}
                        {activeItem.status === "triaged" && (
                          <>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("applied")}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              标记已完成
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("rejected")}
                              className="rounded-lg border border-rose-200 px-3 py-1.5 text-xs font-semibold text-rose-700 hover:bg-rose-50 disabled:opacity-50 dark:border-rose-900 dark:text-rose-300"
                            >
                              驳回
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("queued")}
                              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                            >
                              退回待处理
                            </button>
                          </>
                        )}
                        {(activeItem.status === "applied" || activeItem.status === "rejected") && (
                          <button
                            type="button"
                            disabled={transitionMut.isPending}
                            onClick={() => submitTransition("triaged", true)}
                            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                          >
                            重新打开为处理中
                          </button>
                        )}
                      </>
                    ) : (
                      <>
                        {activeItem.status === "new" && (
                          <>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("contacted")}
                              className="rounded-lg bg-blue-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-blue-700 disabled:opacity-50"
                            >
                              标记已跟进
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("closed")}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              关闭归档
                            </button>
                          </>
                        )}
                        {activeItem.status === "contacted" && (
                          <>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("closed")}
                              className="rounded-lg bg-emerald-600 px-3 py-1.5 text-xs font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
                            >
                              关闭归档
                            </button>
                            <button
                              type="button"
                              disabled={transitionMut.isPending}
                              onClick={() => submitTransition("new")}
                              className="rounded-lg border border-slate-200 px-3 py-1.5 text-xs font-semibold text-slate-600 hover:bg-slate-50 disabled:opacity-50 dark:border-slate-700 dark:text-slate-300"
                            >
                              退回待处理
                            </button>
                          </>
                        )}
                        {activeItem.status === "closed" && (
                          <button
                            type="button"
                            disabled={transitionMut.isPending}
                            onClick={() => submitTransition("contacted", true)}
                            className="rounded-lg border border-amber-300 bg-amber-50 px-3 py-1.5 text-xs font-semibold text-amber-800 hover:bg-amber-100 disabled:opacity-50 dark:border-amber-800 dark:bg-amber-950/50 dark:text-amber-300"
                          >
                            重新打开跟进
                          </button>
                        )}
                      </>
                    )}
                  </div>
                </div>

                {/* Event History Timeline */}
                <div className="px-4 py-3.5">
                  <div className="text-[11px] font-semibold text-slate-500">处理记录</div>
                  {activeDetail.events.length === 0 ? (
                    <p className="mt-2 text-slate-400">暂无记录</p>
                  ) : (
                    <ol className="mt-2 divide-y divide-slate-100 dark:divide-slate-800">
                      {activeDetail.events.map((ev) => (
                        <li key={ev.id} className="py-2">
                          <div className="flex flex-wrap items-center justify-between gap-2">
                            <span className="font-semibold text-slate-800 dark:text-slate-200">
                              {EVENT_LABELS[ev.eventType] ?? ev.eventType}
                            </span>
                            <span className="font-mono text-[11px] text-slate-400 tnum">
                              {ev.actor} · {formatTime(ev.createdAt)}
                            </span>
                          </div>
                          {ev.reason && (
                            <p className="mt-0.5 text-slate-600 dark:text-slate-300">{ev.reason}</p>
                          )}
                          {ev.evidenceRef && (
                            <div className="mt-0.5 font-mono text-[11px] text-slate-500">
                              关联凭据：{ev.evidenceRef}
                            </div>
                          )}
                        </li>
                      ))}
                    </ol>
                  )}
                </div>
              </div>
            )}
          </div>
        )}
      </div>
    </div>
  );
}
