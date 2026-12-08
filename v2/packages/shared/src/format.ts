/**
 * Plain-Chinese consumer formatters (zero infra jargon, zero `0.1月` or raw `ms`).
 */

export function fmtMoney(v: number | null | undefined): string {
  if (v == null || !Number.isFinite(v)) return "—";
  if (v === 0) return "¥0";
  if (v >= 100) return `¥${Math.round(v).toLocaleString("zh-CN")}`;
  if (v >= 1) return `¥${Number(v).toFixed(2).replace(/\.?0+$/, "")}`;
  if (v >= 0.01) return `¥${Number(v).toFixed(4).replace(/\.?0+$/, "")}`;
  return `¥${Number(v).toFixed(6).replace(/\.?0+$/, "")}`;
}

export function fmtSecZh(ms: number | null | undefined): string {
  if (ms == null || !Number.isFinite(ms) || ms <= 0) return "";
  const sec = ms / 1000;
  if (sec < 0.05) return "<0.1秒";
  return `${sec.toFixed(1)}秒`;
}

export function fmtTenBudget(estMon: number | null | undefined): string {
  if (estMon == null || !Number.isFinite(estMon) || estMon <= 0) return "";
  const months = Math.min(99, 10 / estMon);
  if (months < 1) {
    return `¥10约用${Math.max(1, Math.round(months * 30))}天`;
  }
  if (months >= 10) {
    return `¥10约用${Math.round(months)}个月`;
  }
  return `¥10约用${months.toFixed(1)}个月`;
}

export function fmtAgeShort(days: number | null | undefined): string {
  if (days == null || !Number.isFinite(days) || days < 0) return "新站";
  if (days > 365 * 8) return "老域挂载";
  if (days >= 365) return `${(days / 365).toFixed(1)}年老站`;
  return `${Math.max(1, Math.round(days / 30))}个月`;
}

export function fmtRank(rank: number | null | undefined): string {
  if (rank == null || !Number.isFinite(rank) || rank <= 0) return "小众站";
  if (rank >= 10000) {
    return rank < 1_000_000 ? `Top ${(rank / 10000).toFixed(1)}万` : `Top ${Math.round(rank / 10000)}万`;
  }
  return `Top ${Math.round(rank).toLocaleString("zh-CN")}`;
}

export function fmtDiscountZh(offPct: number | null | undefined): string {
  if (offPct == null || !Number.isFinite(offPct) || offPct <= 0) return "暂无基线";
  if (offPct < 10) return "不到官网 1 折";
  if (offPct < 98) return `约官网 ${(offPct / 10).toFixed(1)} 折`;
  if (offPct <= 105) return "与官网接近";
  return `官网 ${(offPct / 100).toFixed(1)} 倍`;
}

export function stationMonogram(name: string, domain: string): string {
  const raw = (name || domain || "R").trim();
  for (const ch of raw) {
    if (/[\da-zA-Z\u4e00-\u9fff]/.test(ch)) return ch.toUpperCase();
  }
  return (domain?.[0] || "R").toUpperCase();
}

export function formatRelativeTime(iso: string | null | undefined): string {
  if (!iso) return "";
  const t = Date.parse(iso);
  if (!Number.isFinite(t)) return "";
  const diffMin = Math.max(0, Math.round((Date.now() - t) / 60000));
  if (diffMin < 2) return "刚刚更新";
  if (diffMin < 60) return `${diffMin} 分钟前`;
  const h = Math.round(diffMin / 60);
  if (h < 24) return `${h} 小时前`;
  return `${Math.round(h / 24)} 天前`;
}
