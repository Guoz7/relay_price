const SELF_OP_HOSTS = new Set(["agentied.top", "free.agentied.top", "api.odys.work", "odys.work"]);

/**
 * Appends clean UTM attribution parameters ONLY to RelayPrice's own self-operated
 * domains (`agentied.top`, `api.odys.work`, etc.) for measuring conversion from
 * RelayPrice into Agentied / Odys. Never mutates third-party URLs.
 */
export function buildSelfOpUrl(
  rawUrl: string,
  campaign: string,
  extra?: { model?: string; scene?: string; content?: string },
): string {
  const trimmed = (rawUrl || "").trim();
  if (!trimmed) return rawUrl;
  try {
    const u = new URL(trimmed);
    const host = u.hostname.toLowerCase();
    const isSelf = SELF_OP_HOSTS.has(host) || host.endsWith(".agentied.top") || host.endsWith(".odys.work");
    if (!isSelf) return trimmed;
    if (!u.searchParams.has("utm_source")) u.searchParams.set("utm_source", "relayprice");
    if (!u.searchParams.has("utm_medium")) u.searchParams.set("utm_medium", "funnel");
    if (campaign && !u.searchParams.has("utm_campaign")) u.searchParams.set("utm_campaign", campaign);
    const contentParts = [extra?.scene, extra?.model, extra?.content].filter(Boolean);
    if (contentParts.length > 0 && !u.searchParams.has("utm_content")) {
      u.searchParams.set("utm_content", contentParts.join("_").slice(0, 80));
    }
    return u.toString();
  } catch {
    return trimmed;
  }
}
