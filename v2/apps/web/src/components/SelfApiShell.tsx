import { type ReactNode } from "react";
import { Link } from "wouter";
import {
  Activity,
  ArrowRight,
  BookOpen,
  Boxes,
  Building2,
  Check,
  Copy,
  KeyRound,
  LogIn,
  Plus,
  Terminal,
  Wallet,
} from "lucide-react";
import { appStore, useAppStore } from "../lib/store";
import type { GatewayConsoleMeta, SelfApiView } from "./GatewayConsolePanel";

export type SelfApiRoomId = Exclude<SelfApiView, "overview">;

interface RoomNavItem {
  id: SelfApiRoomId;
  label: string;
  icon: typeof Boxes;
}

export const SELF_API_ROOMS: readonly RoomNavItem[] = [
  { id: "models", label: "模型与报价", icon: Boxes },
  { id: "docs", label: "快速接入", icon: BookOpen },
  { id: "keys", label: "API 密钥", icon: KeyRound },
  { id: "recharge", label: "钱包与充值", icon: Wallet },
  { id: "usage", label: "调用明细", icon: Activity },
];

interface SelfApiShellProps {
  activeRoom: SelfApiRoomId;
  onSelectRoom: (room: SelfApiRoomId) => void;
  baseUrl: string;
  copiedEndpoint: boolean;
  copyFailedEndpoint: boolean;
  onCopyEndpoint: () => void;
  modelCount: number;
  freeCampaignLabel?: string | null;
  multiChannelActive?: boolean;
  meta: GatewayConsoleMeta;
  onQuickCreateKey: () => void;
  onOpenRecharge: () => void;
  onOpenClientConfig: () => void;
  onOpenEnterpriseInquiry: () => void;
  children: ReactNode;
}

function formatCnyShort(value: number | null): string {
  if (value == null || !Number.isFinite(value)) return "—";
  const abs = Math.abs(value);
  if (abs > 0 && abs < 0.01) return `¥${value.toFixed(4)}`;
  return `¥${value.toFixed(2)}`;
}

export function SelfApiShell({
  activeRoom,
  onSelectRoom,
  baseUrl,
  copiedEndpoint,
  copyFailedEndpoint,
  onCopyEndpoint,
  modelCount,
  freeCampaignLabel,
  multiChannelActive,
  meta,
  onQuickCreateKey,
  onOpenRecharge,
  onOpenClientConfig,
  onOpenEnterpriseInquiry,
  children,
}: SelfApiShellProps) {
  const { authUser, authToken } = useAppStore();
  const signedIn = Boolean(authUser && authToken);
  const isZeroKey = signedIn && meta.keysLoaded && meta.keyCount === 0;
  const freeRatio =
    meta.freeDailyTotal && meta.freeDailyTotal > 0 && meta.freeRemaining != null
      ? Math.max(0, Math.min(100, Math.round((meta.freeRemaining / meta.freeDailyTotal) * 100)))
      : 0;

  return (
    <div className="mx-auto max-w-[1340px] pb-10">
      {/* 1. Grounded In-Site Top Header: Distinct Figure-Ground & Strict Semantic Colors */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-200 pb-3.5 dark:border-slate-800/85">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[20px] sm:text-[22px] font-bold tracking-tight text-slate-950 dark:text-white">
              官方自营 API
            </h1>
            <span className="rounded-md border border-slate-300/90 bg-slate-100 px-2 py-0.5 text-[11px] font-semibold text-slate-700 dark:border-slate-700 dark:bg-slate-800 dark:text-slate-200">
              人民币 1:1 按量
            </span>
            {freeCampaignLabel && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-300 bg-emerald-50 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-800 dark:border-emerald-500/35 dark:bg-emerald-500/10 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                <span>{freeCampaignLabel}</span>
              </span>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-slate-600 dark:text-slate-400">
            免挑站、共用当前比价网账号直连 DeepSeek / Claude / GPT；余额永不过期，调用报错零扣费
            {multiChannelActive ? "，多线路自动切流容灾" : ""}。
          </p>
        </div>

        {/* Right: Tactile Endpoint Copy + Client Config Utility */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyEndpoint}
            title="点击复制 OpenAI 兼容接口地址"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-300/90 bg-white px-2.5 font-mono text-[12px] font-medium text-slate-800 shadow-2xs transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-300"
          >
            <span>{baseUrl}</span>
            {copiedEndpoint ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3 text-slate-400" />
            )}
            {copiedEndpoint && (
              <span className="font-sans text-[11px] font-semibold text-emerald-700 dark:text-emerald-400">
                已复制
              </span>
            )}
            {copyFailedEndpoint && (
              <span className="font-sans text-[11px] font-semibold text-rose-600 dark:text-rose-400">
                失败
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenClientConfig}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-300/90 bg-white px-3 text-[12.5px] font-semibold text-slate-800 shadow-2xs transition-colors hover:border-blue-400 hover:text-blue-700 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Terminal className="h-3.5 w-3.5 text-slate-600 dark:text-slate-300" />
            <span>一键配客户端</span>
          </button>
        </div>
      </div>

      {/* 2. Mobile Compact Dark-Anchor Wallet + Tinted Horizontal Room Tabs (< lg) */}
      <div className="mb-3 space-y-2 lg:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl bg-slate-900 px-3.5 py-2.5 text-[12px] text-slate-100 shadow-xs tnum dark:border dark:border-slate-800">
          {signedIn ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="text-slate-400">余额 </span>
                  <strong className="font-mono text-[14.5px] text-white">
                    {formatCnyShort(meta.balanceCny)}
                  </strong>
                </span>
                {meta.freeDailyTotal != null && meta.freeRemaining != null && (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-400" />
                    <span>
                      免费 {meta.freeRemaining}/{meta.freeDailyTotal} 次
                    </span>
                  </span>
                )}
              </div>
              <button
                type="button"
                disabled={meta.walletFrozen}
                onClick={onOpenRecharge}
                className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-500 px-2.5 text-[11.5px] font-semibold text-slate-950 hover:bg-emerald-400 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                <span>充值</span>
              </button>
            </>
          ) : (
            <>
              <span className="text-slate-200">
                共用比价网账号 · 登录后领免费调用额度
              </span>
              <button
                type="button"
                onClick={() => appStore.setAuthModalOpen(true)}
                className="rounded-md bg-blue-500 px-2.5 py-1 font-semibold text-white hover:bg-blue-400"
              >
                登录领 Key
              </button>
            </>
          )}
        </div>

        <nav
          aria-label="自营 API 功能导航"
          className="rp-no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/95 bg-slate-200/65 p-1 dark:border-slate-800 dark:bg-slate-900"
        >
          {SELF_API_ROOMS.map((room) => {
            const Icon = room.icon;
            const active = activeRoom === room.id;
            return (
              <button
                key={room.id}
                type="button"
                aria-current={active ? "page" : undefined}
                onClick={() => onSelectRoom(room.id)}
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12.5px] transition-all ${
                  active
                    ? "bg-white font-semibold text-slate-950 shadow-xs ring-1 ring-slate-900/10 dark:bg-slate-800 dark:text-white dark:ring-white/10"
                    : "font-medium text-slate-600 hover:text-slate-950 dark:text-slate-300 dark:hover:text-white"
                }`}
              >
                <Icon className={`h-3.5 w-3.5 shrink-0 ${active ? "text-blue-600 dark:text-blue-400" : "opacity-75"}`} />
                <span>{room.label}</span>
                {room.id === "models" && modelCount > 0 && (
                  <span className="rounded bg-slate-100 px-1 font-mono text-[10.5px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                    {modelCount}
                  </span>
                )}
                {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                  <span className="rounded bg-slate-100 px-1 font-mono text-[10.5px] text-slate-600 dark:bg-slate-700 dark:text-slate-300">
                    {meta.keyCount}
                  </span>
                )}
                {room.id === "keys" && isZeroKey && (
                  <span className="rounded bg-emerald-100 px-1 text-[10px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                    待建
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 3. Desktop Standard Relay-Station Dual-Pane Workspace */}
      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start lg:gap-5">
        {/* Left Sticky Sidebar: High-Contrast Ink Anchor Card + Tinted Track Nav */}
        <aside
          aria-label="自营 API 控制台侧栏"
          className="hidden lg:block lg:sticky lg:top-[72px] space-y-3"
        >
          {/* High-Contrast Ink-Slate Account Anchor Card (eliminates white-on-white washout) */}
          <div className="rounded-xl bg-slate-900 p-4 text-slate-100 shadow-sm ring-1 ring-slate-950/10 tnum dark:border dark:border-slate-800 dark:ring-0">
            {signedIn ? (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] font-medium text-slate-400">
                    可用余额
                    {meta.walletFrozen && (
                      <span className="ml-1.5 rounded bg-rose-500/20 px-1.5 py-px text-[10px] font-semibold text-rose-300">
                        已冻结
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={meta.walletFrozen}
                    onClick={onOpenRecharge}
                    className="inline-flex h-6 items-center gap-0.5 rounded-md bg-emerald-500 px-2 text-[11.5px] font-semibold text-slate-950 transition-colors hover:bg-emerald-400 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" />
                    <span>充值</span>
                  </button>
                </div>
                <div className="mt-1 font-mono text-[24px] leading-tight font-bold tracking-tight text-white">
                  {formatCnyShort(meta.balanceCny)}
                </div>

                {meta.freeDailyTotal != null && (
                  <div className="mt-3 border-t border-slate-800 pt-2.5">
                    <div className="flex items-center justify-between gap-1 text-[11.5px]">
                      <span className="text-slate-300">今日免费 DeepSeek</span>
                      <span
                        className={`font-mono font-semibold ${
                          meta.freeRemaining === 0 ? "text-amber-400" : "text-emerald-400"
                        }`}
                      >
                        {meta.freeRemaining != null ? meta.freeRemaining : "—"}/{meta.freeDailyTotal} 次
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${
                          meta.freeRemaining === 0 ? "bg-amber-400" : "bg-emerald-400"
                        }`}
                        style={{ width: `${freeRatio}%` }}
                      />
                    </div>
                  </div>
                )}

                {isZeroKey && activeRoom !== "models" && activeRoom !== "docs" && activeRoom !== "keys" && (
                  <button
                    type="button"
                    disabled={meta.creatingKey || meta.walletFrozen}
                    onClick={onQuickCreateKey}
                    className="mt-3 inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg bg-blue-500 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-400 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{meta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
                  </button>
                )}

                <div className="mt-3 flex items-center justify-between border-t border-slate-800 pt-2.5 text-[11.5px] text-slate-400">
                  <span>密钥 {meta.keyCount} 把</span>
                  <span>累计 {meta.requestCount != null ? meta.requestCount.toLocaleString() : "—"} 次</span>
                </div>
              </div>
            ) : (
              <div>
                <div className="flex items-center gap-1.5 text-[13.5px] font-semibold text-white">
                  <span className="h-2 w-2 rounded-full bg-emerald-400" aria-hidden="true" />
                  <span>比价网同账号直连</span>
                </div>
                <p className="mt-1.5 text-[12px] leading-relaxed text-slate-300">
                  无需重复注册，登录后免充值领 API Key，每天免费试跑 30 次 DeepSeek。
                </p>
                <button
                  type="button"
                  onClick={() =>
                    appStore.openAuthGate("登录后免充值领取自营 API Key 与每日免费调用额度", "login")
                  }
                  className={`mt-3 inline-flex h-8.5 w-full items-center justify-center gap-1.5 rounded-lg px-3 text-[12.5px] font-semibold transition-colors ${
                    activeRoom === "models"
                      ? "bg-blue-500 text-white shadow-xs hover:bg-blue-400"
                      : "border border-white/15 bg-white/10 text-white hover:bg-white/15"
                  }`}
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录免费领 Key</span>
                </button>
              </div>
            )}
          </div>

          {/* 5 Mutually-Separated Rooms on Tinted Track (Crisp Elevated White Active Pill) */}
          <nav
            aria-label="自营 API 功能模块"
            className="rounded-xl border border-slate-200/95 bg-slate-200/60 p-1.5 space-y-1 dark:border-slate-800 dark:bg-slate-900"
          >
            {SELF_API_ROOMS.map((room) => {
              const Icon = room.icon;
              const active = activeRoom === room.id;
              return (
                <button
                  key={room.id}
                  type="button"
                  aria-current={active ? "page" : undefined}
                  onClick={() => onSelectRoom(room.id)}
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-3 py-2 text-left text-[13px] transition-all ${
                    active
                      ? "bg-white font-semibold text-slate-950 shadow-xs ring-1 ring-slate-900/10 dark:bg-slate-800 dark:text-white dark:ring-white/10"
                      : "font-medium text-slate-600 hover:bg-white/60 hover:text-slate-950 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white"
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-blue-600 dark:text-blue-400" : "text-slate-500 dark:text-slate-400"
                      }`}
                    />
                    <span>{room.label}</span>
                  </span>

                  {room.id === "models" && modelCount > 0 && (
                    <span
                      className={`rounded px-1.5 py-px font-mono text-[10.5px] font-semibold ${
                        active
                          ? "bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
                          : "bg-slate-300/60 text-slate-700 dark:bg-slate-800 dark:text-slate-300"
                      }`}
                    >
                      {modelCount}
                    </span>
                  )}
                  {room.id === "docs" && (!signedIn || (meta.requestCount ?? 0) === 0) && (
                    <span
                      className={`rounded px-1.5 py-px text-[10px] font-semibold ${
                        active
                          ? "bg-blue-50 text-blue-700 dark:bg-blue-950/70 dark:text-blue-300"
                          : "bg-slate-300/60 text-slate-600 dark:bg-slate-800 dark:text-slate-400"
                      }`}
                    >
                      30秒
                    </span>
                  )}
                  {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                    <span className="rounded bg-slate-300/60 px-1.5 py-px font-mono text-[10.5px] font-semibold text-slate-700 dark:bg-slate-800 dark:text-slate-300">
                      {meta.keyCount}
                    </span>
                  )}
                  {room.id === "keys" && isZeroKey && (
                    <span className="rounded bg-emerald-100 px-1.5 py-px text-[10.5px] font-semibold text-emerald-800 dark:bg-emerald-950/60 dark:text-emerald-300">
                      待创建
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Quiet In-Site Links */}
          <div className="space-y-1 px-1 text-[12px]">
            <button
              type="button"
              onClick={onOpenEnterpriseInquiry}
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-medium text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800/80 dark:hover:text-slate-100"
            >
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 shrink-0 text-slate-500" />
                <span>团队采购与对公开票</span>
              </span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </button>
            <Link
              href="/"
              className="flex items-center justify-between rounded-lg px-2.5 py-1.5 font-medium text-slate-600 transition-colors hover:bg-slate-200/60 hover:text-slate-950 dark:text-slate-400 dark:hover:bg-slate-800/80 dark:hover:text-slate-100"
            >
              <span>去选站榜对比全网行情</span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </Link>
          </div>
        </aside>

        {/* Right Main Stage: Crisp Elevated White Panel */}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
