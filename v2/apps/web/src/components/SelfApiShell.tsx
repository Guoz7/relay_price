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
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";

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

/**
 * Self-API Dual-Pane Workspace built 100% on the global shadcn/ui Card/Button/Badge/Muted tokens
 * (zero bespoke dark islands on light pages; identical surface language to MarketPage & FreeWelfarePage).
 */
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
    <div className="mx-auto max-w-[1380px] pb-10">
      {/* 1. Standard Site Page Header (matches MarketPage / FreeWelfarePage rhythm) */}
      <div className="mb-3.5 flex flex-wrap items-start justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[19px] sm:text-[21px] font-bold tracking-tight text-foreground">
              官方自营 API
            </h1>
            <Badge variant="secondary">人民币 1:1 按量</Badge>
            {freeCampaignLabel && (
              <Badge variant="success">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                <span>{freeCampaignLabel}</span>
              </Badge>
            )}
          </div>
          <p className="mt-1 text-[12.5px] text-muted-foreground">
            免挑站、共用当前比价网账号直连 DeepSeek / Claude / GPT；余额永不过期，调用报错零扣费
            {multiChannelActive ? "，多线路自动切流容灾" : ""}。
          </p>
        </div>

        <div className="flex flex-wrap items-center gap-2">
          <Button
            type="button"
            variant="outline"
            size="sm"
            onClick={onCopyEndpoint}
            title="点击复制 OpenAI 兼容接口地址"
            className="font-mono"
          >
            <span>{baseUrl}</span>
            {copiedEndpoint ? (
              <Check className="h-3.5 w-3.5 text-emerald-600" />
            ) : (
              <Copy className="h-3 w-3 text-muted-foreground" />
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
          </Button>

          <Button type="button" variant="outline" size="sm" onClick={onOpenClientConfig}>
            <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
            <span>一键配客户端</span>
          </Button>
        </div>
      </div>

      {/* 2. Mobile Compact Wallet Card + Standard Muted Track Nav (< lg) */}
      <div className="mb-3 space-y-2 lg:hidden">
        <Card className="flex flex-wrap items-center justify-between gap-2 px-3.5 py-2.5 text-[12px] tnum">
          {signedIn ? (
            <>
              <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
                <span>
                  <span className="text-muted-foreground">余额 </span>
                  <strong className="font-mono text-[14.5px] text-foreground">
                    {formatCnyShort(meta.balanceCny)}
                  </strong>
                </span>
                {meta.freeDailyTotal != null && meta.freeRemaining != null && (
                  <Badge variant="success">
                    免费 {meta.freeRemaining}/{meta.freeDailyTotal} 次
                  </Badge>
                )}
              </div>
              <Button
                type="button"
                variant="primary"
                size="xs"
                disabled={meta.walletFrozen}
                onClick={onOpenRecharge}
              >
                <Plus className="h-3 w-3" />
                <span>充值</span>
              </Button>
            </>
          ) : (
            <>
              <span className="text-muted-foreground">
                共用比价网账号 · 登录后领免费调用额度
              </span>
              <Button
                type="button"
                variant="primary"
                size="xs"
                onClick={() => appStore.setAuthModalOpen(true)}
              >
                登录领 Key
              </Button>
            </>
          )}
        </Card>

        <nav
          aria-label="自营 API 功能导航"
          className="rp-no-scrollbar flex items-center gap-1 overflow-x-auto rounded-lg border border-border bg-muted p-1"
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
                className={`inline-flex shrink-0 items-center gap-1.5 whitespace-nowrap rounded-md px-2.5 py-1.5 text-[12.5px] transition-all ${
                  active
                    ? "bg-card font-semibold text-primary shadow-2xs ring-1 ring-border dark:text-blue-300"
                    : "font-medium text-muted-foreground hover:text-foreground"
                }`}
              >
                <Icon className="h-3.5 w-3.5 shrink-0" />
                <span>{room.label}</span>
                {room.id === "models" && modelCount > 0 && (
                  <span className="rounded bg-secondary px-1 font-mono text-[10.5px] text-secondary-foreground">
                    {modelCount}
                  </span>
                )}
                {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                  <span className="rounded bg-secondary px-1 font-mono text-[10.5px] text-secondary-foreground">
                    {meta.keyCount}
                  </span>
                )}
                {room.id === "keys" && isZeroKey && (
                  <Badge variant="success" className="px-1 py-0 text-[10px]">
                    待建
                  </Badge>
                )}
              </button>
            );
          })}
        </nav>
      </div>

      {/* 3. Desktop Dual-Pane Workspace (100% Unified Global Card & Muted Track Tokens) */}
      <div className="lg:grid lg:grid-cols-[240px_minmax(0,1fr)] lg:items-start lg:gap-4">
        <aside
          aria-label="自营 API 控制台侧栏"
          className="hidden lg:block lg:sticky lg:top-[72px] space-y-3"
        >
          {/* Standard Global Card for Account & Quota (elevated #fff card on #f1f4f9 canvas) */}
          <Card className="overflow-hidden tnum">
            {signedIn ? (
              <div>
                <div className="p-3.5">
                  <div className="flex items-center justify-between gap-2">
                    <span className="text-[11.5px] font-medium text-muted-foreground">
                      可用余额
                      {meta.walletFrozen && (
                        <Badge variant="destructive" className="ml-1.5 px-1 py-0 text-[10px]">
                          已冻结
                        </Badge>
                      )}
                    </span>
                    <Button
                      type="button"
                      variant="primary"
                      size="xs"
                      disabled={meta.walletFrozen}
                      onClick={onOpenRecharge}
                    >
                      <Plus className="h-3 w-3" />
                      <span>充值</span>
                    </Button>
                  </div>
                  <div className="mt-1 font-mono text-[23px] leading-tight font-bold tracking-tight text-foreground">
                    {formatCnyShort(meta.balanceCny)}
                  </div>

                  {meta.freeDailyTotal != null && (
                    <div className="mt-3 border-t border-border pt-2.5">
                      <div className="flex items-center justify-between gap-1 text-[11.5px]">
                        <span className="font-medium text-muted-foreground">今日免费 DeepSeek</span>
                        <span
                          className={`font-mono font-semibold ${
                            meta.freeRemaining === 0
                              ? "text-amber-600 dark:text-amber-400"
                              : "text-emerald-700 dark:text-emerald-400"
                          }`}
                        >
                          {meta.freeRemaining != null ? meta.freeRemaining : "—"}/{meta.freeDailyTotal} 次
                        </span>
                      </div>
                      <div className="mt-1.5 h-1.5 w-full overflow-hidden rounded-full bg-secondary">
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
                    <Button
                      type="button"
                      variant="primary"
                      size="sm"
                      disabled={meta.creatingKey || meta.walletFrozen}
                      onClick={onQuickCreateKey}
                      className="mt-3 w-full"
                    >
                      <Plus className="h-3.5 w-3.5" />
                      <span>{meta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
                    </Button>
                  )}
                </div>

                <div className="flex items-center justify-between border-t border-border bg-muted/55 px-3.5 py-2 text-[11.5px] text-muted-foreground">
                  <span>密钥 {meta.keyCount} 把</span>
                  <span>累计 {meta.requestCount != null ? meta.requestCount.toLocaleString() : "—"} 次</span>
                </div>
              </div>
            ) : (
              <div>
                <div className="border-b border-border bg-muted/55 px-3.5 py-2.5">
                  <div className="flex items-center gap-1.5 text-[13px] font-semibold text-foreground">
                    <span className="h-2 w-2 rounded-full bg-emerald-500" aria-hidden="true" />
                    <span>比价网同账号直连</span>
                  </div>
                </div>
                <div className="p-3.5">
                  <p className="text-[12px] leading-relaxed text-muted-foreground">
                    无需重复注册，登录后免充值领 API Key，每天免费试跑 30 次 DeepSeek。
                  </p>
                  <Button
                    type="button"
                    variant={activeRoom === "models" ? "primary" : "outline"}
                    size="sm"
                    onClick={() =>
                      appStore.openAuthGate("登录后免充值领取自营 API Key 与每日免费调用额度", "login")
                    }
                    className="mt-3 w-full font-semibold"
                  >
                    <LogIn className="h-3.5 w-3.5" />
                    <span>登录免费领 Key</span>
                  </Button>
                </div>
              </div>
            )}
          </Card>

          {/* 5 Rooms using the exact Global Muted Track + Card Active Pill token pattern */}
          <nav
            aria-label="自营 API 功能模块"
            className="rounded-xl border border-border bg-muted p-1.5 space-y-1"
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
                      ? "bg-card font-semibold text-primary shadow-2xs ring-1 ring-border dark:text-blue-300"
                      : "font-medium text-muted-foreground hover:bg-card/60 hover:text-foreground"
                  }`}
                >
                  <span className="inline-flex items-center gap-2.5">
                    <Icon
                      className={`h-4 w-4 shrink-0 ${
                        active ? "text-primary dark:text-blue-400" : "text-muted-foreground"
                      }`}
                    />
                    <span>{room.label}</span>
                  </span>

                  {room.id === "models" && modelCount > 0 && (
                    <span
                      className={`rounded px-1.5 py-px font-mono text-[10.5px] font-semibold ${
                        active
                          ? "bg-blue-50 text-primary dark:bg-blue-950/70 dark:text-blue-300"
                          : "bg-background/80 text-muted-foreground"
                      }`}
                    >
                      {modelCount}
                    </span>
                  )}
                  {room.id === "docs" && (!signedIn || (meta.requestCount ?? 0) === 0) && (
                    <span
                      className={`rounded px-1.5 py-px text-[10px] font-semibold ${
                        active
                          ? "bg-blue-50 text-primary dark:bg-blue-950/70 dark:text-blue-300"
                          : "bg-background/80 text-muted-foreground"
                      }`}
                    >
                      30秒
                    </span>
                  )}
                  {room.id === "keys" && signedIn && meta.keyCount > 0 && (
                    <span className="rounded bg-background/80 px-1.5 py-px font-mono text-[10.5px] font-semibold text-muted-foreground">
                      {meta.keyCount}
                    </span>
                  )}
                  {room.id === "keys" && isZeroKey && (
                    <Badge variant="success" className="px-1.5 py-px text-[10px]">
                      待创建
                    </Badge>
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
              className="flex w-full items-center justify-between rounded-lg px-2.5 py-1.5 text-left font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <span className="inline-flex items-center gap-1.5">
                <Building2 className="h-3.5 w-3.5 shrink-0" />
                <span>团队采购与对公开票</span>
              </span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </button>
            <Link
              href="/"
              className="flex items-center justify-between rounded-lg px-2.5 py-1.5 font-medium text-muted-foreground transition-colors hover:bg-accent hover:text-accent-foreground"
            >
              <span>去选站榜对比全网行情</span>
              <ArrowRight className="h-3 w-3 opacity-60" />
            </Link>
          </div>
        </aside>

        {/* Right Main Stage */}
        <div className="min-w-0 flex-1">{children}</div>
      </div>
    </div>
  );
}
