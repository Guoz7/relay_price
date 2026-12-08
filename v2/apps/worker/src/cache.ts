import type { Context } from "hono";
import type { Env } from "./env.js";

/**
 * Edge Cache helper backed by Cloudflare Workers Cache API (SWR)
 * with automatic invalidation keyed on `meta.data_version`.
 */
export async function getDataVersion(db: D1Database): Promise<string> {
  try {
    const row = await db.prepare("SELECT value FROM meta WHERE key = 'data_version'").first<{ value: string }>();
    return row?.value || "v0";
  } catch {
    return "v0";
  }
}

const API_SCHEMA_VERSION = "s5-shield";

export async function cachedJson<T>(
  c: Context<{ Bindings: Env }>,
  ttlSeconds: number,
  swrSeconds: number,
  compute: () => Promise<T>,
): Promise<Response> {
  const ver = `${API_SCHEMA_VERSION}:${await getDataVersion(c.env.DB)}`;
  const url = new URL(c.req.url);
  url.searchParams.set("__v", ver);
  const cacheKey = new Request(url.toString(), { method: "GET" });

  const cache = (caches as unknown as { default?: Cache }).default;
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
    c.executionCtx.waitUntil(cache.put(cacheKey, resp.clone()));
  }
  return resp;
}
