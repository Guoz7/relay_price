import { useEffect, useState } from "react";
import type {
  FinalVerifyVerdict,
  VerifyCheckReceiptV2,
  VerifyReportV2,
  VerifySuiteCheckId,
} from "@relay/shared";

export const VERIFY_REPORTS_STORAGE_KEY = "rp.verify.reports.v2";
export const MAX_LOCAL_VERIFY_REPORTS = 30;
export const VERIFY_REPORTS_UPDATED_EVENT = "rp:verify-reports-updated";

export function sanitizeReportForArchive(report: VerifyReportV2): VerifyReportV2 {
  const clone = { ...report } as VerifyReportV2 & Record<string, unknown>;
  delete clone.apiKey;
  delete clone.api_key;
  delete clone.sessionCredential;
  delete clone.session_credential;
  delete clone.authorization;
  return clone as VerifyReportV2;
}

export function loadLocalVerifyReports(): VerifyReportV2[] {
  if (typeof localStorage === "undefined") return [];
  try {
    const raw = localStorage.getItem(VERIFY_REPORTS_STORAGE_KEY);
    if (!raw) return [];
    const parsed: unknown = JSON.parse(raw);
    if (!Array.isArray(parsed)) return [];
    return parsed
      .filter(
        (item): item is VerifyReportV2 =>
          Boolean(item) &&
          typeof item === "object" &&
          typeof (item as VerifyReportV2).reportId === "string" &&
          typeof (item as VerifyReportV2).stationDomain === "string" &&
          Array.isArray((item as VerifyReportV2).checks),
      )
      .map(sanitizeReportForArchive)
      .sort((a, b) => (Date.parse(b.testedAt || "") || 0) - (Date.parse(a.testedAt || "") || 0))
      .slice(0, MAX_LOCAL_VERIFY_REPORTS);
  } catch {
    return [];
  }
}

function writeLocalVerifyReports(reports: VerifyReportV2[]): VerifyReportV2[] {
  const capped = reports.map(sanitizeReportForArchive).slice(0, MAX_LOCAL_VERIFY_REPORTS);
  try {
    localStorage.setItem(VERIFY_REPORTS_STORAGE_KEY, JSON.stringify(capped));
    if (typeof window !== "undefined") {
      window.dispatchEvent(new CustomEvent(VERIFY_REPORTS_UPDATED_EVENT));
    }
  } catch {
    // ignore quota / private mode storage errors
  }
  return capped;
}

export function saveLocalVerifyReport(report: VerifyReportV2): VerifyReportV2[] {
  const clean = sanitizeReportForArchive(report);
  const existing = loadLocalVerifyReports().filter((r) => r.reportId !== clean.reportId);
  return writeLocalVerifyReports([clean, ...existing]);
}

export function removeLocalVerifyReport(reportId: string): VerifyReportV2[] {
  const next = loadLocalVerifyReports().filter((r) => r.reportId !== reportId);
  return writeLocalVerifyReports(next);
}

export function clearLocalVerifyReports(): VerifyReportV2[] {
  return writeLocalVerifyReports([]);
}

export function useLocalVerifyReports(): VerifyReportV2[] {
  const [reports, setReports] = useState<VerifyReportV2[]>(() => loadLocalVerifyReports());

  useEffect(() => {
    const sync = () => setReports(loadLocalVerifyReports());
    const onStorage = (e: StorageEvent) => {
      if (!e.key || e.key === VERIFY_REPORTS_STORAGE_KEY) sync();
    };
    window.addEventListener(VERIFY_REPORTS_UPDATED_EVENT, sync);
    window.addEventListener("storage", onStorage);
    return () => {
      window.removeEventListener(VERIFY_REPORTS_UPDATED_EVENT, sync);
      window.removeEventListener("storage", onStorage);
    };
  }, []);

  return reports;
}

export function extractStationDomain(baseUrl: string, fallbackDomain?: string): string {
  const trimmed = baseUrl.trim();
  if (trimmed) {
    try {
      const candidate = trimmed.startsWith("http") ? trimmed : `https://${trimmed}`;
      const host = new URL(candidate).hostname.trim().toLowerCase();
      if (host && host.includes(".") && !host.includes("*") && !host.startsWith("rp_")) {
        return host;
      }
    } catch {
      // fall through to fallbackDomain
    }
  }
  const fb = (fallbackDomain || "").trim().toLowerCase();
  if (fb && fb.includes(".") && !fb.includes("*") && !fb.startsWith("rp_")) {
    return fb;
  }
  return "";
}

export function formatAuthoritativeLevel(level: "A" | "B", testMode?: "byok" | "platform_blind"): string {
  return level === "A" || testMode === "platform_blind" ? "Level A 盲测" : "Level B 自测参考";
}

export function formatFxDeviationPct(pct: number | null | undefined): string {
  if (pct == null || !Number.isFinite(pct)) return "—";
  const sign = pct > 0 ? "+" : "";
  return `${sign}${pct.toFixed(1)}%`;
}

export const VERDICT_META: Record<
  FinalVerifyVerdict,
  {
    label: string;
    shortLabel: string;
    bannerCls: string;
    badgeCls: string;
    textCls: string;
  }
> = {
  PASS: {
    label: "PASS · 验真通过",
    shortLabel: "PASS",
    bannerCls: "border-emerald-200 bg-emerald-50/75 dark:border-emerald-900 dark:bg-emerald-950/40",
    badgeCls: "bg-emerald-600 text-white",
    textCls: "text-emerald-700 dark:text-emerald-300",
  },
  PARTIAL: {
    label: "PARTIAL · 部分通过（含降级或预警）",
    shortLabel: "PARTIAL",
    bannerCls: "border-amber-200 bg-amber-50/75 dark:border-amber-900 dark:bg-amber-950/40",
    badgeCls: "bg-amber-500 text-white",
    textCls: "text-amber-800 dark:text-amber-300",
  },
  FAIL: {
    label: "FAIL · 硬门禁未通过",
    shortLabel: "FAIL",
    bannerCls: "border-rose-200 bg-rose-50/75 dark:border-rose-900 dark:bg-rose-950/40",
    badgeCls: "bg-rose-600 text-white",
    textCls: "text-rose-700 dark:text-rose-300",
  },
  SUSPECTED_CHEATING: {
    label: "SUSPECTED_CHEATING · 疑似掺假或篡改",
    shortLabel: "SUSPECTED_CHEATING",
    bannerCls: "border-rose-300 bg-rose-100/80 dark:border-rose-800 dark:bg-rose-950/60",
    badgeCls: "bg-rose-700 text-white",
    textCls: "text-rose-800 dark:text-rose-200",
  },
};

export const CHECK_STATUS_META: Record<
  VerifyCheckReceiptV2["status"],
  {
    label: string;
    cardCls: string;
    badgeCls: string;
    iconCls: string;
  }
> = {
  pass: {
    label: "通过",
    cardCls: "border-emerald-200 bg-emerald-50/65 dark:border-emerald-900/80 dark:bg-emerald-950/35",
    badgeCls: "bg-emerald-600/15 text-emerald-700 dark:bg-emerald-500/20 dark:text-emerald-300",
    iconCls: "text-emerald-600 dark:text-emerald-400",
  },
  warn: {
    label: "预警",
    cardCls: "border-amber-200 bg-amber-50/70 dark:border-amber-900/80 dark:bg-amber-950/35",
    badgeCls: "bg-amber-500/15 text-amber-800 dark:bg-amber-500/20 dark:text-amber-300",
    iconCls: "text-amber-600 dark:text-amber-400",
  },
  fail: {
    label: "异常",
    cardCls: "border-rose-200 bg-rose-50/70 dark:border-rose-900/80 dark:bg-rose-950/35",
    badgeCls: "bg-rose-600/15 text-rose-700 dark:bg-rose-500/20 dark:text-rose-300",
    iconCls: "text-rose-600 dark:text-rose-400",
  },
  skipped: {
    label: "跳过",
    cardCls: "border-slate-200 bg-slate-50/70 dark:border-slate-800 dark:bg-slate-950/40",
    badgeCls: "bg-slate-200 text-slate-600 dark:bg-slate-800 dark:text-slate-400",
    iconCls: "text-slate-400",
  },
};

export const CHECK_DISPLAY_META: Record<VerifySuiteCheckId, { title: string; subtitle: string }> = {
  routing: {
    title: "路由与目录对齐",
    subtitle: "`/v1/models` 映射与回显核查",
  },
  fingerprint: {
    title: "动态微算指纹",
    subtitle: "Mulberry32 种子扰动 + TTFT/TPS",
  },
  thinking: {
    title: "Thinking 签名防伪",
    subtitle: "正反篡改负测（拒收伪造签名）",
  },
  tool: {
    title: "Typed Tool 防吞工具",
    subtitle: "BFCL 动态 Schema 工具调起",
  },
  cache: {
    title: "双轮 Prompt Cache",
    subtitle: "同前缀二次读取缓存命中",
  },
  iq_trace: {
    title: "6 步状态机追踪",
    subtitle: "确定性变量演进防截断",
  },
  iq_logic: {
    title: "4×3 唯一解逻辑",
    subtitle: "SAT 约束满足防弱模型混冒",
  },
  iq_constraints: {
    title: "IFEval 约束遵循",
    subtitle: "字数/标点/结构硬格式验证",
  },
  context_hop: {
    title: "RULER 长文多跳",
    subtitle: "4k–16k 指针追踪防静默缩窗",
  },
  billing_audit: {
    title: "余额差分汇率审计",
    subtitle: "实扣汇率 vs 宣称汇率比对",
  },
};
