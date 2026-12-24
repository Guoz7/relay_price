import { useQuery } from "@tanstack/react-query";
import { KeyRound, LogIn, Zap } from "lucide-react";
import {
  fetchGatewayFreeQuota,
  GatewayApiError,
  tokenScopeTag,
  type GatewayFreeCampaign,
} from "../lib/gatewayClient";
import { appStore, useAppStore } from "../lib/store";

interface FreeTrialStripProps {
  freeCampaign?: GatewayFreeCampaign | null;
  onFocusKeys: () => void;
  onQuickConfig: (modelId: string) => void;
}

function formatBonusTokens(tokens: number): string {
  if (!Number.isFinite(tokens) || tokens <= 0) return "";
  if (tokens >= 1_000_000) {
    const m = tokens / 1_000_000;
    return `${Number(m.toFixed(2))}M tokens`;
  }
  if (tokens >= 1000) {
    const k = tokens / 1000;
    return `${Number(k.toFixed(1))}K tokens`;
  }
  return `${Math.floor(tokens).toLocaleString()} tokens`;
}

export function FreeTrialStrip({
  freeCampaign,
  onFocusKeys,
  onQuickConfig,
}: FreeTrialStripProps) {
  const { authToken } = useAppStore();
  const signedIn = Boolean(authToken);
  const sessionScope = tokenScopeTag(authToken);

  const freeQuotaQ = useQuery({
    queryKey: ["gateway-console", "free-quota", sessionScope],
    queryFn: () => fetchGatewayFreeQuota(authToken),
    enabled: signedIn && Boolean(freeCampaign),
    staleTime: 20_000,
    retry: false,
  });

  if (!freeCampaign) return null;

  // Guest view: zero-recharge acquisition wedge
  if (!signedIn) {
    return (
      <section
        aria-label="零充值免费试跑"
        className="border-b border-slate-100 bg-emerald-50/45 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-emerald-950/20"
      >
        <div className="flex flex-wrap items-center justify-between gap-2.5 text-[12.5px] tnum">
          <div className="flex min-w-0 items-center gap-2 text-slate-800 dark:text-slate-100">
            <span
              className="h-2 w-2 shrink-0 rounded-full bg-emerald-500"
              aria-hidden="true"
            />
            <span className="min-w-0 leading-snug">
              零充值试跑 · 登录后每天免费调用{" "}
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-300">
                {freeCampaign.dailyCalls}
              </span>{" "}
              次{" "}
              <span className="font-semibold text-slate-900 dark:text-white">
                {freeCampaign.modelDisplayName}
              </span>
              ，无需充值即可配端
            </span>
          </div>

          <button
            type="button"
            onClick={() =>
              appStore.openAuthGate(
                `登录后每天免费调用 ${freeCampaign.dailyCalls} 次 ${freeCampaign.modelDisplayName}，无需充值即可配端`,
                "login",
              )
            }
            className="inline-flex min-h-[32px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-emerald-600 px-3 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-emerald-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-emerald-500"
          >
            <LogIn className="h-3.5 w-3.5 shrink-0" />
            <span>免费领额度</span>
          </button>
        </div>
      </section>
    );
  }

  // Hide cleanly when backend reports campaign ended or session expired (console already shows re-login bar)
  if (freeQuotaQ.isSuccess && freeQuotaQ.data.campaign === null) return null;
  if (freeQuotaQ.error instanceof GatewayApiError && freeQuotaQ.error.status === 401) return null;

  const activeCampaign = freeQuotaQ.data?.campaign ?? freeCampaign;
  const dailyCalls = activeCampaign.dailyCalls;
  const remaining = freeQuotaQ.data?.dailyCallsRemaining;
  const bonusTokens = freeQuotaQ.data?.bonusTokensRemaining ?? 0;
  const hasActiveKey = freeQuotaQ.data?.hasActiveKey;
  const resetNote = (freeCampaign.resetNote || activeCampaign.resetNote || "北京时间 0 点重置").trim();
  const depleted = remaining === 0;

  return (
    <section
      aria-label="今日免费试跑额度"
      className="border-b border-slate-100 bg-emerald-50/40 px-3.5 py-2.5 sm:px-4 dark:border-slate-800 dark:bg-emerald-950/20"
    >
      <div className="flex flex-wrap items-center justify-between gap-2.5 text-[12.5px] tnum">
        <div className="flex min-w-0 flex-wrap items-center gap-x-2 gap-y-1 text-slate-800 dark:text-slate-100">
          <span
            className={`h-2 w-2 shrink-0 rounded-full ${
              depleted ? "bg-amber-500" : "bg-emerald-500"
            }`}
            aria-hidden="true"
          />
          <span className="min-w-0 leading-snug">
            今日免费试跑{" "}
            <span className="font-semibold text-slate-900 dark:text-white">
              {activeCampaign.modelDisplayName}
            </span>
            ：剩{" "}
            <span
              className={`font-mono font-semibold ${
                depleted
                  ? "text-amber-700 dark:text-amber-300"
                  : "text-emerald-700 dark:text-emerald-300"
              }`}
            >
              {remaining != null ? `${remaining} / ${dailyCalls}` : `— / ${dailyCalls}`}
            </span>{" "}
            次
          </span>
          {bonusTokens > 0 && (
            <span className="font-mono text-[11.5px] font-medium text-emerald-700 dark:text-emerald-300">
              + 奖励额度 {formatBonusTokens(bonusTokens)}
            </span>
          )}
          <span className="text-[11.5px] text-slate-500 dark:text-slate-400">
            {resetNote}
          </span>
        </div>

        <div className="shrink-0">
          {freeQuotaQ.isPending ? (
            <span className="text-[11.5px] text-slate-400 dark:text-slate-500">
              读取额度…
            </span>
          ) : hasActiveKey === false ? (
            <button
              type="button"
              onClick={onFocusKeys}
              className="inline-flex min-h-[32px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg bg-blue-600 px-3 py-1 text-[12px] font-semibold text-white transition-colors hover:bg-blue-700 focus-visible:outline-2 focus-visible:outline-offset-2 focus-visible:outline-blue-500"
            >
              <KeyRound className="h-3.5 w-3.5 shrink-0" />
              <span>创建 Key 立即试跑</span>
            </button>
          ) : (
            <button
              type="button"
              onClick={() => onQuickConfig(activeCampaign.modelId)}
              className="inline-flex min-h-[32px] sm:min-h-0 shrink-0 items-center gap-1 whitespace-nowrap rounded-lg border border-emerald-300 bg-white px-3 py-1 text-[12px] font-semibold text-emerald-700 transition-colors hover:border-emerald-400 hover:bg-emerald-50 dark:border-emerald-800 dark:bg-slate-900 dark:text-emerald-300 dark:hover:bg-emerald-950/60"
            >
              <Zap className="h-3.5 w-3.5 shrink-0" />
              <span>一键配端试跑</span>
            </button>
          )}
        </div>
      </div>
    </section>
  );
}
