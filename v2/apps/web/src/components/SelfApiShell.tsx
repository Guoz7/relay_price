import { type ReactNode } from "react";
import { Link } from "wouter";
import {
  Activity,
  Building2,
  Check,
  Copy,
  FlaskConical,
  KeyRound,
  LayoutGrid,
  LogIn,
  Plus,
  Terminal,
  Wallet,
  Zap,
} from "lucide-react";
import { appStore, useAppStore } from "../lib/store";
import type { GatewayConsoleMeta, SelfApiView } from "./GatewayConsolePanel";
import { Badge } from "./ui/badge";
import { Button } from "./ui/button";
import { Card } from "./ui/card";
import { Tabs, TabsList, TabsTrigger } from "./ui/tabs";

export type SelfApiRoomId = Exclude<SelfApiView, "overview" | "docs">;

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
 * OpenRouter / New API Modern Plaza Shell:
 * Full-width 1380px canvas with official shadcn/ui Tabs, 1-line compact asset/activation strip,
 * and zero clunky left sidebar squeezing the 3-column Model Card Grid.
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

  return (
    <div className="mx-auto max-w-[1380px] space-y-3.5 pb-10">
      {/* Row 1: Unified Header + Official shadcn/ui Tabs */}
      <div className="flex flex-wrap items-center justify-between gap-3">
        <div className="min-w-0">
          <div className="flex flex-wrap items-center gap-2">
            <h1 className="text-[20px] sm:text-[22px] font-bold tracking-tight text-foreground">
              官方自营 API
            </h1>
            <Badge variant="secondary">人民币 1:1</Badge>
            {freeCampaignLabel && (
              <Badge variant="success">
                <span className="h-1.5 w-1.5 rounded-full bg-emerald-500" aria-hidden="true" />
                <span>{freeCampaignLabel}</span>
              </Badge>
            )}
          </div>
          <p className="mt-0.5 text-[12.5px] text-muted-foreground">
            比价网同账号直连 · 同一把 Key 通用全系主力模型 · 余额永不过期 · 报错零扣费
            {multiChannelActive ? " · 多线路自动容灾" : ""}
          </p>
        </div>

        <Tabs
          value={activeRoom}
          onValueChange={(val) => onSelectRoom(val as SelfApiRoomId)}
          className="w-full sm:w-auto"
        >
          <TabsList className="grid w-full grid-cols-4 sm:inline-flex sm:w-auto">
            <TabsTrigger value="models" className="gap-1.5">
              <LayoutGrid className="h-3.5 w-3.5" />
              <span>模型广场</span>
              {modelCount > 0 && (
                <span className="hidden sm:inline rounded bg-secondary px-1 font-mono text-[10px] text-secondary-foreground tnum">
                  {modelCount}
                </span>
              )}
            </TabsTrigger>
            <TabsTrigger value="keys" className="gap-1.5">
              <KeyRound className="h-3.5 w-3.5" />
              <span>API 密钥</span>
              {signedIn && meta.keyCount > 0 && (
                <span className="hidden sm:inline rounded bg-secondary px-1 font-mono text-[10px] text-secondary-foreground tnum">
                  {meta.keyCount}
                </span>
              )}
              {isZeroKey && (
                <span className="hidden sm:inline h-1.5 w-1.5 rounded-full bg-emerald-500" />
              )}
            </TabsTrigger>
            <TabsTrigger value="recharge" className="gap-1.5">
              <Wallet className="h-3.5 w-3.5" />
              <span>钱包充值</span>
            </TabsTrigger>
            <TabsTrigger value="usage" className="gap-1.5">
              <Activity className="h-3.5 w-3.5" />
              <span>调用明细</span>
            </TabsTrigger>
          </TabsList>
        </Tabs>
      </div>

      {/* Row 2: Compact 1-Line Live Asset & Activation Bar (Single Foveal CTA) */}
      <Card className="flex flex-wrap items-center justify-between gap-3 px-4 py-2.5 tnum">
        <div className="flex min-w-0 flex-wrap items-center gap-x-4 gap-y-1.5 text-[12.5px]">
          {/* Copyable Unified Endpoint */}
          <button
            type="button"
            onClick={onCopyEndpoint}
            title="点击复制 OpenAI 兼容接口地址"
            className="inline-flex items-center gap-1.5 rounded-md border border-border bg-muted/70 px-2.5 py-1 font-mono text-[12px] font-medium text-foreground transition-colors hover:border-primary/50 hover:text-primary"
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
              <span className="font-sans text-[11px] font-semibold text-destructive">失败</span>
            )}
          </button>

          {signedIn ? (
            <>
              <span className="inline-flex items-center gap-1.5">
                <span className="text-muted-foreground">可用余额</span>
                <strong className="font-mono text-[15px] font-bold text-foreground">
                  {formatCnyShort(meta.balanceCny)}
                </strong>
                {meta.walletFrozen && (
                  <Badge variant="destructive" className="px-1 py-0 text-[10px]">
                    已冻结
                  </Badge>
                )}
              </span>

              {meta.freeDailyTotal != null && (
                <span className="inline-flex items-center gap-1.5">
                  <span className="text-muted-foreground">今日免费 DeepSeek</span>
                  <strong
                    className={`font-mono text-[13.5px] font-bold ${
                      meta.freeRemaining === 0
                        ? "text-amber-600 dark:text-amber-400"
                        : "text-emerald-700 dark:text-emerald-400"
                    }`}
                  >
                    {meta.freeRemaining != null ? meta.freeRemaining : "—"}/{meta.freeDailyTotal} 次
                  </strong>
                </span>
              )}

              <span className="hidden md:inline text-muted-foreground">
                密钥 <strong className="font-mono text-foreground">{meta.keyCount}</strong> 把 · 累计{" "}
                <strong className="font-mono text-foreground">
                  {meta.requestCount != null ? meta.requestCount.toLocaleString() : "—"}
                </strong>{" "}
                次调用
              </span>
            </>
          ) : (
            <span className="text-muted-foreground">
              点任意模型卡即可查看配端与代码；登录后无需充值直接领 API Key 试跑免费模型
            </span>
          )}
        </div>

        {/* Single Context-Aware Action Cluster */}
        <div className="flex flex-wrap items-center gap-2">
          {!signedIn ? (
            <>
              <Button type="button" variant="outline" size="sm" onClick={onOpenClientConfig}>
                <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
                <span>10秒配端</span>
              </Button>
              {activeRoom === "models" && (
                <Button
                  type="button"
                  variant="primary"
                  size="sm"
                  onClick={() =>
                    appStore.openAuthGate("登录后免充值领取自营 API Key 与每日免费调用额度", "login")
                  }
                >
                  <LogIn className="h-3.5 w-3.5" />
                  <span>登录免费领 Key</span>
                </Button>
              )}
            </>
          ) : isZeroKey ? (
            <>
              <Button
                type="button"
                variant="outline"
                size="sm"
                disabled={meta.walletFrozen}
                onClick={onOpenRecharge}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>充值</span>
              </Button>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={meta.creatingKey || meta.walletFrozen}
                onClick={onQuickCreateKey}
              >
                <Zap className="h-3.5 w-3.5 fill-current" />
                <span>{meta.creatingKey ? "生成中…" : "一键生成第一把 Key"}</span>
              </Button>
            </>
          ) : (
            <>
              <Button type="button" variant="outline" size="sm" onClick={onOpenClientConfig}>
                <Terminal className="h-3.5 w-3.5 text-muted-foreground" />
                <span>10秒配端</span>
              </Button>
              <Link
                href={`/playground?mode=byok&baseUrl=${encodeURIComponent(baseUrl)}&name=${encodeURIComponent("官方自营API")}`}
                className="inline-flex h-8 items-center gap-1.5 rounded-md border border-input bg-card px-3 text-xs font-medium text-card-foreground shadow-2xs transition-colors hover:bg-accent"
              >
                <FlaskConical className="h-3.5 w-3.5 text-muted-foreground" />
                <span>实测沙盒</span>
              </Link>
              <Button
                type="button"
                variant="primary"
                size="sm"
                disabled={meta.walletFrozen}
                onClick={onOpenRecharge}
              >
                <Plus className="h-3.5 w-3.5" />
                <span>充值余额</span>
              </Button>
            </>
          )}
        </div>
      </Card>

      {/* Main Content Stage */}
      <div>{children}</div>

      {/* Quiet Bottom Enterprise & Transparency Bar */}
      <div className="flex flex-wrap items-center justify-between gap-2 pt-1 text-[12px] text-muted-foreground">
        <div className="flex flex-wrap items-center gap-x-3 gap-y-1">
          <span className="inline-flex items-center gap-1 font-medium text-foreground">
            <Building2 className="h-3.5 w-3.5 text-muted-foreground" />
            企业对公打款与增值税发票
          </span>
          <button
            type="button"
            onClick={onOpenEnterpriseInquiry}
            className="font-medium text-primary hover:underline"
          >
            申请对公 / 开票 →
          </button>
        </div>
        <div className="flex flex-wrap items-center gap-3">
          <Link href="/" className="hover:text-primary">
            去选站榜对比全网 9,073 站行情 →
          </Link>
          <Link href="/governance" className="hover:text-primary">
            平台中立与透明度说明
          </Link>
        </div>
      </div>
    </div>
  );
}
