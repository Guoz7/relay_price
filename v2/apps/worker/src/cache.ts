import type { Context } from "hono";
import type { Env } from "./env.js";
import { loadLiveRateOverrides } from "./lib/rate-overrides.js";
import { loadCoreSnapshot } from "./lib/snapshot.js";

const API_SCHEMA_VERSION = "s9-opus-hardened";

// Per-isolate cached data_version so hot requests never hit D1 just to compute cache keys.
let memoVersion: { val: string; expiresAt: number } | null = null;

/**
 * Resolves current data_version with minimal/zero D1 overhead:
 * 1) Isolate RAM cache (120s TTL)
 * 2) Internal snapshot core.json version (0 D1 reads)
 * 3) D1 meta fallback (only when snapshot is absent, e.g. unit tests)
 * Never resets a valid cached version to "v0" on D1 errors.
 */
export async function getDataVersion(db: D1Database, env?: Env): Promise<string> {
  const now = Date.now();
  if (memoVersion && memoVersion.expiresAt > now) {
    return memoVersion.val;
  }

  if (env) {
    const core = await loadCoreSnapshot(env);
    if (core?.dataVersion) {
      memoVersion = { val: core.dataVersion, expiresAt: now + 120_000 };
      return core.dataVersion;
    }
  }

  try {
    const row = await db.prepare("SELECT value FROM meta WHERE key = 'data_version'").first<{ value: string }>();
    const ver = row?.value || memoVersion?.val || "v0";
    memoVersion = { val: ver, expiresAt: now + 120_000 };
    return ver;
  } catch {
    return memoVersion?.val || "v0";
  }
}

export function resetDataVersionCacheForTests(): void {
  memoVersion = null;
}

export async function cachedJson<T>(
  c: Context<{ Bindings: Env }>,
  ttlSeconds: number,
  swrSeconds: number,
  compute: () => Promise<T>,
): Promise<Response> {
  const [baseVer, overrides] = await Promise.all([
    getDataVersion(c.env.DB, c.env),
    loadLiveRateOverrides(c.env),
  ]);
  const ver = overrides.version
    ? `${API_SCHEMA_VERSION}:${baseVer}:${overrides.version}`
    : `${API_SCHEMA_VERSION}:${baseVer}`;
  const url = new URL(c.req.url);
  url.searchParams.set("__v", ver);
  const cacheKey = new Request(url.toString(), { method: "GET" });

  const cache = typeof caches !== "undefined" ? (caches as unknown as { default?: Cache }).default : undefined;
  if (cache) {
    const hit = await cache.match(cacheKey);
    if (hit) {
      const resp = new Response(hit.body, hit);
      resp.headers.set("X-Cache", "HIT");
      resp.headers.set("X-Data-Version", ver);
      return resp;
    }
  }

  const data = await compute();
  const body = JSON.stringify(data);
  const resp = new Response(body, {
    status: 200,
    headers: {
      "Content-Type": "application/json; charset=utf-8",
      "Cache-Control": `public, max-age=30, s-maxage=${ttlSeconds}, stale-while-revalidate=${swrSeconds}`,
      "X-Cache": "MISS",
      "X-Data-Version": ver,
    },
  });

  if (cache) {
    const putPromise = cache.put(cacheKey, resp.clone());
    try {
      c.executionCtx.waitUntil(putPromise);
    } catch {
      void putPromise;
    }
  }
  return resp;
}
