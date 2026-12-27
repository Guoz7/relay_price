import { useEffect, useState } from "react";
import { Link } from "wouter";
import {
  SideDrawer,
  SideDrawerTabs,
  DRAWER_SCROLL_AREA,
  DRAWER_CARD,
  DRAWER_MUTED,
  DRAWER_INK,
  DRAWER_PRIMARY,
  DRAWER_SECONDARY,
} from "./SideDrawer";
import type { LiveBenchGroupRep, LiveBenchStationRecord } from "../lib/api";
import { appStore } from "../lib/store";

export function fmtBenchRatioX(r: number): string {
  const third = Math.round(r * 1000) % 10;
  return `${r.toFixed(third !== 0 ? 3 : 2)}x`;
}

export function fmtBenchRatioRange(g: LiveBenchGroupRep): string {
  if (Math.abs(g.maxR - g.minR) < 0.004) return fmtBenchRatioX(g.minR);
  return `${fmtBenchRatioX(g.minR).replace(/x$/, "")}-${fmtBenchRatioX(g.maxR)}`;
}

export function fmtBenchLatency(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "—";
  if (ms < 1000) return `${Math.round(ms)}ms`;
  return `${(ms / 1000).toFixed(1)}s`;
}

export function fmtBenchPct(pct: number): string {
  if (pct >= 99.95) return "100";
  return Number.isInteger(pct) ? String(pct) : pct.toFixed(1);
}

function humanizeParrotReason(reason: string, ok: number): string {
  if (ok === 1 || reason === "pass") return "一致通过";
  if (reason.startsWith("echo_mismatch:")) return `模型回显不符 (${reason.slice(14)})`;
  if (reason === "prompt_ad_injected") return "检出推广词注入";
  if (reason === "parrot_drift") return "序列或算术偏移";
  if (reason.startsWith("http_")) return `接口异常 (${reason.replace("http_", "HTTP ")})`;
  if (reason === "empty_stream") return "空流返回";
  return "响应超时";
}

export function MiniBenchStatusStrip({
  bars,
  totalSlots = 12,
  mode = "parrot",
  barClassName = "h-2.5 w-[3px]",
}: {
  bars: string;
  totalSlots?: number;
  mode?: "heartbeat" | "parrot";
  barClassName?: string;
}) {
  const chars = (bars || "").slice(-totalSlots).split("");
  const padLeft = Math.max(0, totalSlots - chars.length);
  const slots: Array<string | null> = [...Array.from({ length: padLeft }, () => null), ...chars];
  return (
    <span className="inline-flex items-center gap-[2px]" aria-hidden="true">
      {slots.map((ch, i) => {
        let cls = "bg-slate-200/80 dark:bg-slate-800";
        if (mode === "parrot") {
          if (ch === "p") cls = "bg-emerald-500";
          else if (ch === "f") cls = "bg-amber-500";
        } else {
          if (ch === "o") cls = "bg-emerald-500";
          else if (ch === "s") cls = "bg-amber-400";
          else if (ch === "f") cls = "bg-rose-500";
        }
        return <span key={i} className={`rounded-[1px] ${barClassName} ${cls}`} />;
      })}
    </span>
  );
}

export type ParrotFamilyTab = "ds" | "gpt" | "claude";

export interface ParrotDrawerTarget {
  name: string;
  domain: string;
  domainMasked?: string;
  siteToken?: string;
  liveBench: LiveBenchStationRecord;
  preferredFamily?: ParrotFamilyTab | null;
}

export function ParrotEvidenceDrawer({
  target,
  onClose,
}: {
  target: ParrotDrawerTarget | null;
  onClose: () => void;
}) {
  const p = target?.liveBench?.probe;
  const pickInitialTab = (): ParrotFamilyTab => {
    const pref = target?.preferredFamily;
    if (pref === "ds" && p?.pDs) return "ds";
    if (pref === "claude" && p?.pClaude) return "claude";
    if (pref === "gpt" && p?.pGpt) return "gpt";
    if (p?.pDs) return "ds";
    if (p?.pGpt) return "gpt";
    return "claude";
  };

  const [activeTab, setActiveTab] = useState<ParrotFamilyTab>(pickInitialTab);

  useEffect(() => {
    setActiveTab(pickInitialTab());
  }, [target?.siteToken, target?.domain, target?.preferredFamily, Boolean(p?.pDs), Boolean(p?.pGpt), Boolean(p?.pClaude)]);

  if (!target || !p) return null;
  const lb = target.liveBench;
  const displayDomain = target.domainMasked || target.domain;
  const siteId = target.siteToken || target.domain;
  const detailHref = `/s/${encodeURIComponent(siteId)}`;
  const activeFam = activeTab === "ds" ? p.pDs : activeTab === "gpt" ? p.pGpt : p.pClaude;

  const tabItems: Array<readonly [ParrotFamilyTab, string]> = [];
  if (p.pDs) tabItems.push(["ds", `DeepSeek (${p.pDs.pass}/${p.pDs.tot} 一致)`]);
  if (p.pGpt) tabItems.push(["gpt", `GPT (${p.pGpt.pass}/${p.pGpt.tot} 一致)`]);
  if (p.pClaude) tabItems.push(["claude", `Claude (${p.pClaude.pass}/${p.pClaude.tot} 一致)`]);

  const cacheBits: string[] = [];
  if (p.cacheDs != null) cacheBits.push(`DS ${p.cacheDs.toFixed(1)}%`);
  if (p.cacheGpt != null) cacheBits.push(`G ${p.cacheGpt.toFixed(1)}%`);
  if (p.cacheClaude != null) cacheBits.push(`C ${p.cacheClaude.toFixed(1)}%`);

  return (
    <SideDrawer
      title={`${target.name || displayDomain} · 模型指纹与鹦鹉测试`}
      subtitle="逐轮核对真实流式输出中的上游模型回显、算术校验与 12 段序列完整度，排查偷换轻量模型与推广词注入。"
      close={onClose}
      maxWidthClass="max-w-[660px]"
      tabs={
        tabItems.length > 1 ? (
          <SideDrawerTabs
            items={tabItems}
            active={activeTab}
            onChange={setActiveTab}
            ariaLabel="检测模型家族"
            idPrefix="parrot-fam"
          />
        ) : undefined
      }
      footer={
        <div className="flex w-full items-center justify-between gap-2">
          <button
            type="button"
            onClick={() => {
              onClose();
              appStore.openKeyTester(siteId, target.name || displayDomain);
            }}
            className={DRAWER_SECONDARY}
          >
            带自己的 Key 现场复测
          </button>
          <Link href={detailHref} onClick={onClose} className={DRAWER_PRIMARY}>
            查看站点完整档案 →
          </Link>
        </div>
      }
    >
      <div className={`${DRAWER_SCROLL_AREA} space-y-3.5 tnum`}>
        {/* Telemetry Summary */}
        <div className="grid grid-cols-3 gap-2.5 text-xs">
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>7 日流式连通</div>
            <div className={`mt-1 text-sm ${DRAWER_INK}`}>
              {fmtBenchPct(p.sr7d)}% · {p.n7d} 次
            </div>
          </div>
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>首字 / 吐字速度</div>
            <div className={`mt-1 text-sm ${DRAWER_INK}`}>
              {fmtBenchLatency(p.ttftLast)} · {p.tps != null ? `${p.tps} TPS` : "—"}
            </div>
          </div>
          <div className={`${DRAWER_CARD} px-3 py-2.5`}>
            <div className={DRAWER_MUTED}>双轮同前缀缓存</div>
            <div className={`mt-1 text-xs ${DRAWER_INK}`}>
              {cacheBits.length > 0 ? cacheBits.join(" · ") : "样本不足"}
            </div>
          </div>
        </div>

        {/* Group Multiplier & Ratio Breakdown Strip */}
        {(lb.ds || lb.gpt || lb.claude || lb.fxTxt || lb.sys) && (
          <div className={`${DRAWER_CARD} flex flex-wrap items-center gap-x-2.5 gap-y-1.5 px-3.5 py-2.5 text-xs`}>
            {lb.sys && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-medium text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                {lb.sys}
              </span>
            )}
            {lb.fxTxt && (
              <span className="text-slate-600 dark:text-slate-300">
                充值 <strong className="font-mono">{lb.fxTxt}</strong>
              </span>
            )}
            {lb.ds && (
              <span className="text-slate-600 dark:text-slate-300">
                优选 DS <strong className="font-mono text-emerald-700 dark:text-emerald-400">{fmtBenchRatioX(lb.ds.prefR)}</strong>{" "}
                <span className="text-slate-400">({lb.ds.prefG}，区间 {fmtBenchRatioRange(lb.ds)})</span>
              </span>
            )}
            {lb.gpt && (
              <span className="text-slate-600 dark:text-slate-300">
                优选 GPT <strong className="font-mono text-emerald-700 dark:text-emerald-400">{fmtBenchRatioX(lb.gpt.prefR)}</strong>{" "}
                <span className="text-slate-400">({lb.gpt.prefG}，区间 {fmtBenchRatioRange(lb.gpt)})</span>
              </span>
            )}
            {lb.claude && (
              <span className="text-slate-600 dark:text-slate-300">
                优选 Claude{" "}
                <strong className="font-mono text-emerald-700 dark:text-emerald-400">{fmtBenchRatioX(lb.claude.prefR)}</strong>{" "}
                <span className="text-slate-400">({lb.claude.prefG}，区间 {fmtBenchRatioRange(lb.claude)})</span>
              </span>
            )}
            {lb.lowR != null && (
              <span className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11px] text-slate-500 dark:bg-slate-800 dark:text-slate-400">
                待核验低价 {fmtBenchRatioX(lb.lowR)} · 不参与排序
              </span>
            )}
          </div>
        )}

        {/* Per-Round Table */}
        {activeFam && (
          <div className={DRAWER_CARD}>
            <div className="flex flex-wrap items-center justify-between gap-2 border-b border-slate-100 px-3.5 py-2.5 text-xs dark:border-slate-800">
              <div className="flex items-center gap-2">
                <span className={DRAWER_INK}>抽检型号</span>
                <code className="rounded bg-slate-100 px-1.5 py-0.5 font-mono text-[11.5px] text-slate-700 dark:bg-slate-800 dark:text-slate-200">
                  {activeFam.model}
                </code>
              </div>
              <span className="font-mono font-semibold text-emerald-700 dark:text-emerald-400">
                一致 {activeFam.pass}/{activeFam.tot}
              </span>
            </div>

            <div className="overflow-x-auto">
              <table className="w-full border-collapse text-left text-xs">
                <thead>
                  <tr className="border-b border-slate-100 bg-slate-50/60 text-[11px] font-medium text-slate-500 dark:border-slate-800 dark:bg-slate-950/40 dark:text-slate-400">
                    <th className="py-2 pl-3.5 pr-2">采样时间</th>
                    <th className="px-2 py-2">上游回显模型</th>
                    <th className="px-2 py-2">首字 / 吐字</th>
                    <th className="py-2 pl-2 pr-3.5 text-right">一致性判定</th>
                  </tr>
                </thead>
                <tbody className="divide-y divide-slate-100 dark:divide-slate-800/80">
                  {activeFam.rounds.map((rd, idx) => {
                    const [hhmmss, reqM, echoM, passFlag, reason, ttft, tps] = rd;
                    const passed = passFlag === 1;
                    return (
                      <tr key={`${hhmmss}-${idx}`}>
                        <td className="py-2 pl-3.5 pr-2 font-mono text-[11.5px] text-slate-500">{hhmmss}</td>
                        <td className="px-2 py-2 font-mono text-[11.5px] text-slate-800 dark:text-slate-200">
                          {echoM || <span className="text-slate-400">{reqM} (未回显字段)</span>}
                        </td>
                        <td className="px-2 py-2 font-mono text-[11.5px] text-slate-600 dark:text-slate-300">
                          {fmtBenchLatency(ttft)}
                          {tps != null ? ` · ${Math.round(tps)} TPS` : ""}
                        </td>
                        <td className="py-2 pl-2 pr-3.5 text-right">
                          <span
                            className={`inline-flex rounded px-1.5 py-0.5 text-[11px] font-semibold ${
                              passed
                                ? "bg-emerald-50 text-emerald-700 dark:bg-emerald-950/60 dark:text-emerald-300"
                                : "bg-amber-50 text-amber-700 dark:bg-amber-950/60 dark:text-amber-300"
                            }`}
                          >
                            {humanizeParrotReason(reason, passFlag)}
                          </span>
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        )}
      </div>
    </SideDrawer>
  );
}
