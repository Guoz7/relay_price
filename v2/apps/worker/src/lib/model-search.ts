/**
 * Shared model search tokenization, alias normalization, and relevance scoring.
 * Ensures queries like "nano ban3", "nano banana", "nanobanana3", or "claude 5.5"
 * match canonical slugs like "gemini-nano-banana-3" and "claude-sonnet-5-5".
 */

const ALIAS_EXPANSIONS: ReadonlyArray<[RegExp, string]> = [
  [/小香蕉/g, " nano banana "],
  [/香蕉/g, " banana "],
  [/nanobanana/gi, " nano banana "],
  [/(?<![a-z])ds(?![a-z])/gi, " deepseek "],
  [/deepseek/gi, " deepseek "],
];

export function normalizeQueryPhrase(raw: string): string {
  let text = (raw || "").trim().toLowerCase();
  for (const [pattern, replacement] of ALIAS_EXPANSIONS) {
    text = text.replace(pattern, replacement);
  }
  return text.replace(/\s+/g, " ").trim();
}

export function tokenizeModelQuery(raw: string): string[] {
  const normalized = normalizeQueryPhrase(raw);
  if (!normalized) return [];
  // Split on whitespace/punctuation AND letter<->digit boundaries (e.g. "ban3" -> "ban", "3")
  const separated = normalized
    .replace(/([a-z])([0-9])/g, "$1 $2")
    .replace(/([0-9])([a-z])/g, "$1 $2");
  const rawTokens = separated
    .split(/[\s\-_./:,|+]+/)
    .map((t) => t.trim())
    .filter(Boolean);
  return Array.from(new Set(rawTokens)).slice(0, 8);
}

export interface SearchableModelFields {
  slug: string;
  canonical: string;
  canonicalLower?: string;
  displayName?: string;
  displayNameLower?: string;
  isFlagship?: number;
  stationCount: number;
}

export function scoreModelMatch(model: SearchableModelFields, rawQuery: string): number {
  const clean = normalizeQueryPhrase(rawQuery);
  if (!clean) return 1;

  const slugLower = model.slug.toLowerCase();
  const canLower = model.canonicalLower ?? model.canonical.toLowerCase();
  const dnLower = model.displayNameLower ?? (model.displayName || "").toLowerCase();

  if (slugLower === clean || canLower === clean || dnLower === clean) {
    return 1000;
  }

  const normalizedHay = `${canLower} ${dnLower} ${slugLower}`
    .replace(/[-_./:,]+/g, " ")
    .replace(/\s+/g, " ");
  const compactQuery = clean.replace(/[\s\-_./:,]+/g, "");
  const compactHay = `${canLower}${dnLower}${slugLower}`.replace(/[\s\-_./:,]+/g, "");

  if (canLower.startsWith(clean) || dnLower.startsWith(clean) || slugLower.startsWith(clean)) {
    return 800;
  }
  if (canLower.includes(clean) || dnLower.includes(clean) || slugLower.includes(clean)) {
    return 600;
  }
  if (compactQuery.length >= 2 && compactHay.includes(compactQuery)) {
    return 500;
  }

  const tokens = tokenizeModelQuery(rawQuery);
  if (tokens.length === 0) return 0;

  let boundaryHits = 0;
  for (const tok of tokens) {
    const inNorm = normalizedHay.includes(tok);
    const inCompact = compactHay.includes(tok);
    if (!inNorm && !inCompact) {
      return 0;
    }
    if (normalizedHay.includes(` ${tok}`) || normalizedHay.startsWith(tok)) {
      boundaryHits += 1;
    }
  }
  return 200 + boundaryHits * 25;
}

export function buildSqlModelSearchPredicate(rawQuery: string): {
  clause: string;
  params: string[];
} | null {
  const tokens = tokenizeModelQuery(rawQuery);
  if (tokens.length === 0) return null;
  const parts: string[] = [];
  const params: string[] = [];
  for (const tok of tokens.slice(0, 6)) {
    const like = `%${tok}%`;
    parts.push("(LOWER(canonical) LIKE ? OR LOWER(display_name) LIKE ? OR LOWER(slug) LIKE ?)");
    params.push(like, like, like);
  }
  return {
    clause: parts.join(" AND "),
    params,
  };
}
