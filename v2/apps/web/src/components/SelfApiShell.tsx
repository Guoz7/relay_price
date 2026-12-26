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
      {/* 1. Crisp In-Site Top Header: Clear Identity + Single Primary Action */}
      <div className="mb-4 flex flex-wrap items-start justify-between gap-3 border-b border-slate-200/80 pb-3.5 dark:border-slate-800/85">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[19px] sm:text-[21px] font-bold tracking-tight text-slate-900 dark:text-white">
              官方自营 API
            </h1>
            <span className="rounded-md bg-blue-50 px-2 py-0.5 text-[11px] font-semibold text-blue-700 dark:bg-blue-950/70 dark:text-blue-300">
              人民币 1:1 按量
            </span>
            {freeCampaignLabel && (
              <span className="inline-flex items-center gap-1.5 rounded-full border border-emerald-500/30 bg-emerald-500/10 px-2.5 py-0.5 text-[11.5px] font-semibold text-emerald-700 dark:text-emerald-300">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                <span>{freeCampaignLabel}</span>
              </span>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-slate-500 dark:text-slate-400">
            免挑站、共用当前比价网账号直连 DeepSeek / Claude / GPT；余额永不过期，调用报错零扣费
            {multiChannelActive ? "，多线路自动切流容灾" : ""}。
          </p>
        </div>

        {/* Right: Copyable Endpoint + Calm Client Config Utility (Single-Foveal: no duplicate blue login button here) */}
        <div className="flex flex-wrap items-center gap-2">
          <button
            type="button"
            onClick={onCopyEndpoint}
            title="点击复制 OpenAI 兼容接口地址"
            className="inline-flex h-8 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-2.5 font-mono text-[12px] text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200 dark:hover:text-blue-300"
          >
            <span>{baseUrl}</span>
            {copiedEndpoint ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3 text-slate-400" />
            )}
            {copiedEndpoint && (
              <span className="font-sans text-[11px] font-medium text-emerald-600 dark:text-emerald-400">
                已复制
              </span>
            )}
            {copyFailedEndpoint && (
              <span className="font-sans text-[11px] font-medium text-rose-600 dark:text-rose-400">
                失败
              </span>
            )}
          </button>

          <button
            type="button"
            onClick={onOpenClientConfig}
            className="inline-flex h-8 shrink-0 items-center gap-1.5 rounded-lg border border-slate-200 bg-white px-3 text-[12.5px] font-medium text-slate-700 transition-colors hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-900 dark:text-slate-200"
          >
            <Terminal className="h-3.5 w-3.5" />
            <span>一键配客户端</span>
          </button>
        </div>
      </div>

      {/* 2. Mobile Compact Wallet + Horizontal Room Tabs (< lg) */}
      <div className="mb-3 space-y-2 lg:hidden">
        <div className="flex flex-wrap items-center justify-between gap-2 rounded-xl border border-slate-200/85 bg-white px-3.5 py-2.5 text-[12px] tnum dark:border-slate-800 dark:bg-slate-900">
          {signedIn ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="text-slate-500 dark:text-slate-400">余额 </span>
                  <strong className="font-mono text-[14px] text-slate-900 dark:text-white">
                    {formatCnyShort(meta.balanceCny)}
                  </strong>
                </span>
                {meta.freeDailyTotal != null && meta.freeRemaining != null && (
                  <span className="inline-flex items-center gap-1 font-medium text-emerald-700 dark:text-emerald-300">
                    <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" />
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
                className="inline-flex h-7 items-center gap-1 rounded-md bg-emerald-600 px-2.5 text-[11.5px] font-semibold text-white hover:bg-emerald-700 disabled:opacity-50"
              >
                <Plus className="h-3 w-3" />
                <span>充值</span>
              </button>
            </>
          ) : (
            <>
              <span className="text-slate-600 dark:text-slate-300">
                共用比价网账号 · 登录后领免费调用额度
              </span>
              <button
                type="button"
                onClick={() => appStore.setAuthModalOpen(true)}
                className="font-semibold text-blue-600 dark:text-blue-400"
              >
                登录 / 注册 →
              </button>
            </>
          )}
        </div>

        <nav
          aria-label="自营 API 功能导航"
          className="rp-no-scrollbar flex items-center gap-1 overflow-x-auto rounded-xl border border-slate-200/85 bg-white p-1 dark:border-slate-800 dark:bg-slate-900"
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
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-lg px-2.5 py-1.5 text-[12.5px] font-medium transition-colors ${
                  active
                    ? "bg-blue-50 text-blue-700 dark:bg-blue-950/65 dark:text-blue-300"
                    : "text-slate-600 hover:bg-slate-100/80 dark:text-slate-300 dark:hover:bg-slate-800/70"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{room.label}</span>
                {room.id === "models" && modelCount > 0 && (
                  <span className="rounded bg-slate-100 px-1 font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {modelCount}
                  </span>
                )}
                {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                  <span className="rounded bg-slate-100 px-1 font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                    {meta.keyCount}
                  </span>
                )}
                {room.id === "keys" && isZeroKey && (
                  <span className="rounded bg-emerald-50 px-1 text-[10px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                    待建
                  </span>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 3. Desktop Standard Relay-Station Dual-Pane Workspace */}
      <div className="lg:grid lg:grid-cols-[236px_minmax(0,1fr)] lg:items-start lg:gap-4">
        {/* Left Sticky Sidebar: Account Summary + 5 Clear Business Rooms */}
        <aside
          aria-label="自营 API 控制台侧栏"
          className="hidden lg:block lg:sticky lg:top-[72px] space-y-3"
        >
          {/* Account & Free Quota Summary */}
          <div className="rounded-xl border border-slate-200/85 bg-white p-3.5 tnum dark:border-slate-800 dark:bg-slate-900">
            {signedIn ? (
              <div>
                <div className="flex items-center justify-between gap-2">
                  <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
                    可用余额
                    {meta.walletFrozen && (
                      <span className="ml-1.5 rounded bg-rose-100 px-1 py-px text-[10px] font-semibold text-rose-700 dark:bg-rose-950/70 dark:text-rose-300">
                        已冻结
                      </span>
                    )}
                  </span>
                  <button
                    type="button"
                    disabled={meta.walletFrozen}
                    onClick={onOpenRecharge}
                    className="inline-flex h-6 items-center gap-0.5 rounded-md bg-emerald-600 px-2 text-[11.5px] font-semibold text-white transition-colors hover:bg-emerald-700 disabled:opacity-50"
                  >
                    <Plus className="h-3 w-3" />
                    <span>充值</span>
                  </button>
                </div>
                <div className="mt-1 font-mono text-[22px] leading-tight font-bold tracking-tight text-slate-900 dark:text-white">
                  {formatCnyShort(meta.balanceCny)}
                </div>

                {meta.freeDailyTotal != null && (
                  <div className="mt-3 border-t border-slate-100 pt-2.5 dark:border-slate-800">
                    <div className="flex items-center justify-between gap-1 text-[11.5px]">
                      <span className="text-slate-600 dark:text-slate-300">今日免费 DeepSeek</span>
                      <span
                        className={`font-mono font-semibold ${
                          meta.freeRemaining === 0
                            ? "text-amber-600 dark:text-amber-400"
                            : "text-emerald-600 dark:text-emerald-400"
                        }`}
                      >
                        {meta.freeRemaining != null ? meta.freeRemaining : "—"}/{meta.freeDailyTotal} 次
                      </span>
                    </div>
                    <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-slate-100 dark:bg-slate-800">
                      <div
                        className={`h-full rounded-full transition-all ${
                          meta.freeRemaining === 0 ? "bg-amber-500" : "bg-emerald-500"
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
                    className="mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1 rounded-lg bg-blue-600 px-3 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 disabled:opacity-50"
                  >
                    <Plus className="h-3.5 w-3.5" />
                    <span>{meta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
                  </button>
                )}

                <div className="mt-3 flex items-center justify-between border-t border-slate-100 pt-2.5 text-[11.5px] text-slate-500 dark:border-slate-800 dark:text-slate-400">
                  <span>密钥 {meta.keyCount} 把</span>
                  <span>累计 {meta.requestCount != null ? meta.requestCount.toLocaleString() : "—"} 次</span>
                </div>
              </div>
            ) : (
              <div>
                <div className="text-[13px] font-semibold text-slate-900 dark:text-white">
                  比价网同账号直连
                </div>
                <p className="mt-1 text-[11.5px] leading-relaxed text-slate-500 dark:text-slate-400">
                  无需重复注册，登录后免充值领 API Key，每天免费试跑 DeepSeek。
                </p>
                <button
                  type="button"
                  onClick={() =>
                    appStore.openAuthGate("登录后免充值领取自营 API Key 与每日免费调用额度", "login")
                  }
                  className={`mt-2.5 inline-flex h-8 w-full items-center justify-center gap-1.5 rounded-lg px-3 text-[12px] font-semibold transition-colors ${
                    activeRoom === "models"
                      ? "bg-blue-600 text-white hover:bg-blue-700"
                      : "border border-slate-200 bg-slate-50 text-slate-700 hover:border-blue-300 hover:text-blue-600 dark:border-slate-700 dark:bg-slate-800/80 dark:text-slate-200 dark:hover:border-blue-700"
                  }`}
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录免费领 Key</span>
                </button>
              </div>
            )}
          </div>

          {/* 5 Mutually-Separated Relay-Station Rooms */}
          <nav
            aria-label="自营 API 功能模块"
            className="rounded-xl border border-slate-200/85 bg-white p-1.5 space-y-0.5 dark:border-slate-800 dark:bg-slate-900"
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
                  className={`flex w-full items-center justify-between gap-2 rounded-lg px-2.5 py-2 text-left text-[13px] font-medium transition-colors ${
                    active
                      ? "bg-blue-50 text-blue-700 dark:bg-blue-950/65 dark:text-blue-300"
                      : "text-slate-600 hover:bg-slate-100/80 hover:text-slate-900 dark:text-slate-300 dark:hover:bg-slate-800/70 dark:hover:text-white"
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon className="h-4 w-4 shrink-0 opacity-85" />
                    <span>{room.label}</span>
                  </span>

                  {room.id === "models" && modelCount > 0 && (
                    <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {modelCount}
                    </span>
                  )}
                  {room.id === "docs" && (!signedIn || (meta.requestCount ?? 0) === 0) && (
                    <span className="rounded bg-slate-100 px-1.5 py-px text-[10px] font-medium text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                      30秒
                    </span>
                  )}
                  {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                    <span className="rounded bg-slate-100 px-1.5 py-px font-mono text-[10.5px] text-slate-600 dark:bg-slate-800 dark:text-slate-300">
                      {meta.keyCount}
                    </span>
                  )}
                  {room.id === "keys" && isZeroKey && (
                    <span className="rounded bg-emerald-50 px-1.5 py-px text-[10.5px] font-semibold text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300">
                      待创建
                    </span>
                  )}
                </button>
              );
            })}
          </nav>

          {/* Quiet In-Site Links (Never jumps outside 比价网) */}
          <div className="space-y-1 px-1 text-[12px]">
            <button
              type="button"
              onClick={onOpenEnterpriseInquiry}
              className="flex w-full items-center justify-between rounded-lg px-2 py-1.5 text-left text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/80 dark:hover:text-slate-100"
            >
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 shrink-0" />
                <span>团队采购与对公开票</span>
              </span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </button>
            <Link
              href="/"
              className="flex items-center justify-between rounded-lg px-2 py-1.5 text-slate-500 transition-colors hover:bg-slate-100 hover:text-slate-900 dark:text-slate-400 dark:hover:bg-slate-800/80 dark:hover:text-slate-100"
            >
              <span>去选站榜对比全网行情</span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </Link>
          </div>
        </aside>

        {/* Right Main Stage: Pure Single-Purpose Room */}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
