/**
 * 共享 CSV 工具：RFC 4180 转义 + 公式注入（CSV Injection）防护 + 浏览器下载。
 * Vault 台账导出与管理后台导出共用，避免重复实现。
 */

const FORMULA_TRIGGER = /^[=+\-@\t\r]/;

/** 单元格转义：去前导空白后若以 = + - @ \t \r 开头则加单引号前缀，再按 RFC4180 加引号转义。 */
export function escapeCsvCell(value: unknown): string {
  let s = value === null || value === undefined ? "" : String(value);
  // 真正的 number（如负延迟差值）不是用户可控文本，不加前缀以免破坏数值列。
  const isPlainNumber = typeof value === "number" && Number.isFinite(value);
  if (!isPlainNumber && FORMULA_TRIGGER.test(s.replace(/^\s+/, ""))) s = `'${s}`;
  if (/[",\r\n]/.test(s)) return `"${s.replace(/"/g, '""')}"`;
  return s;
}

/** 构建 CSV 文本：UTF-8 BOM（Excel 友好）+ CRLF 换行。 */
export function buildCsvContent(
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): string {
  const lines = [headers, ...rows].map((r) => r.map(escapeCsvCell).join(","));
  return `\uFEFF${lines.join("\r\n")}\r\n`;
}

/** 触发浏览器下载 CSV 文件。 */
export function downloadCsvFile(
  filename: string,
  headers: readonly string[],
  rows: ReadonlyArray<ReadonlyArray<unknown>>,
): void {
  const blob = new Blob([buildCsvContent(headers, rows)], { type: "text/csv;charset=utf-8" });
  const url = URL.createObjectURL(blob);
  const a = document.createElement("a");
  a.href = url;
  a.download = filename;
  document.body.appendChild(a);
  a.click();
  a.remove();
  setTimeout(() => URL.revokeObjectURL(url), 1000);
}
