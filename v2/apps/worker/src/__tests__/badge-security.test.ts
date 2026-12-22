import { beforeEach, describe, expect, it, vi } from "vitest";
import app from "../index.js";
import type { Env } from "../env.js";
import { invalidatePriceShieldCache, PRICE_SHIELD_KV_KEY } from "../lib/price-shield.js";
import { encodeSiteToken } from "../lib/shield.js";
import { badgeRoutes } from "../routes/badge.js";

interface MockStation {
  name: string;
  status: string;
  isFlagged: boolean;
  uptime30d: number | null;
}

const mockStations = new Map<string, MockStation>();

vi.mock("../lib/snapshot.js", async (importOriginal) => {
  const actual = await importOriginal<typeof import("../lib/snapshot.js")>();
  return {
    ...actual,
    getSnapshotStationByDomain: async (_env: Env, domain: string) => {
      const st = mockStations.get(domain.toLowerCase());
      if (!st) return null;
      return {
        domain: domain.toLowerCase(),
        domainLower: domain.toLowerCase(),
        name: st.name,
        status: st.status,
        isFlagged: st.isFlagged,
        uptime30d: st.uptime30d,
      };
    },
    loadCoreSnapshot: async () => null,
    loadStationsSnapshot: async () => null,
    loadMarketQuotesSnapshot: async () => null,
  };
});

function makeMockEnv(opts?: {
  blacklistDomains?: string[];
  d1Stations?: Record<string, { name: string; status: string; is_flagged: number; uptime_30d: number | null }>;
  sponsoredRow?: { expires_at: string } | null | "MISSING_TABLE";
}) {
  const kvPut = vi.fn();
  const kvDelete = vi.fn();
  const dbRun = vi.fn();
  const dbBatch = vi.fn();
  const dbExec = vi.fn();

  const AUTH_KV = {
    get: vi.fn(async (key: string) => {
      if (key === PRICE_SHIELD_KV_KEY && opts?.blacklistDomains) {
        return {
          enabled: true,
          mode: "aggregate",
          blacklistDomains: opts.blacklistDomains,
        };
      }
      return null;
    }),
    put: kvPut,
    delete: kvDelete,
  } as unknown as KVNamespace;

  const sqlQueries: string[] = [];

  const DB = {
    prepare: vi.fn((sql: string) => {
      sqlQueries.push(sql);
      return {
        bind: (...args: unknown[]) => ({
          first: async () => {
            if (sql.includes("FROM stations")) {
              const dom = String(args[0] || "").toLowerCase();
              return opts?.d1Stations?.[dom] ?? null;
            }
            if (sql.includes("FROM probe_measurements")) {
              if (opts?.sponsoredRow === "MISSING_TABLE") {
                throw new Error("D1_ERROR: no such table: probe_measurements");
              }
              return opts?.sponsoredRow ?? null;
            }
            return null;
          },
          run: dbRun,
        }),
      };
    }),
    batch: dbBatch,
    exec: dbExec,
  } as unknown as D1Database;

  const env = {
    SHIELD_SECRET: "badge-security-test-secret-2026",
    AUTH_KV,
    DB,
  } as unknown as Env;

  return { env, spies: { kvPut, kvDelete, dbRun, dbBatch, dbExec, sqlQueries } };
}

async function fetchBadge(path: string, env: Env): Promise<Response> {
  return badgeRoutes.fetch(new Request(`https://agentied.work${path}`), env);
}

describe("Stage 2C live SVG badge security & honesty", () => {
  beforeEach(() => {
    mockStations.clear();
    invalidatePriceShieldCache();
  });

  it("preserves rp_* Base64URL token case before stripping .svg and never leaks real domain", async () => {
    const domain = "Alpha-Relay-Check.example";
    const { env, spies } = makeMockEnv();
    const token = await encodeSiteToken(domain, env);
    // Ensure we actually exercise a mixed-case rp_* token
    expect(token.startsWith("rp_")).toBe(true);
    expect(token).not.toBe(token.toLowerCase());

    mockStations.set(domain.toLowerCase(), {
      name: "晴空转发",
      status: "active",
      isFlagged: false,
      uptime30d: 98.6,
    });

    const res = await fetchBadge(`/badge/${encodeURIComponent(token)}.svg`, env);
    expect(res.status).toBe(200);
    const body = await res.text();

    expect(body).toContain("晴空转发");
    expect(body).toContain("已收录 · 30天可达 99%");
    expect(body).toContain("#10b981");
    expect(body).not.toContain(domain.toLowerCase());
    expect(body).not.toContain("alpha-relay-check");
    expect(body).not.toContain("防降智通过");
    expect(body).not.toMatch(/[SABC]\s+\d+分/);

    expect(res.headers.get("content-type")).toBe("image/svg+xml; charset=utf-8");
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    expect(res.headers.get("x-content-type-options")).toBe("nosniff");
    expect(res.headers.get("referrer-policy")).toBe("no-referrer");
    expect(res.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=900");

    // Zero DB or KV writes on badge views
    expect(spies.kvPut).not.toHaveBeenCalled();
    expect(spies.kvDelete).not.toHaveBeenCalled();
    expect(spies.dbRun).not.toHaveBeenCalled();
    expect(spies.dbBatch).not.toHaveBeenCalled();
    expect(spies.dbExec).not.toHaveBeenCalled();
  });

  it("returns neutral 状态待核 with no-store for blacklisted/shielded, hidden, closed, and unknown/XSS slugs", async () => {
    const { env } = makeMockEnv({
      blacklistDomains: ["fraud-station.example"],
    });
    mockStations.set("fraud-station.example", {
      name: "黑名单泄露站名",
      status: "active",
      isFlagged: false,
      uptime30d: 99,
    });
    mockStations.set("hidden-site.example", {
      name: "隐藏站点名称",
      status: "hidden",
      isFlagged: false,
      uptime30d: 99,
    });
    mockStations.set("closed-site.example", {
      name: "已关停站点名称",
      status: "closed",
      isFlagged: true,
      uptime30d: 12,
    });

    const shieldedToken = await encodeSiteToken("fraud-station.example", env);
    const hiddenToken = await encodeSiteToken("hidden-site.example", env);
    const closedToken = await encodeSiteToken("closed-site.example", env);

    const cases = [
      `/badge/${encodeURIComponent(shieldedToken)}.svg`,
      `/badge/fraud-station.example.svg`,
      `/badge/${encodeURIComponent(hiddenToken)}.svg`,
      `/badge/${encodeURIComponent(closedToken)}.svg`,
      `/badge/unknown-station.example.svg`,
      `/badge/${encodeURIComponent('<script>alert(1)</script>')}.svg`,
      `/badge/${encodeURIComponent('evil"onload="alert(1)')}.svg`,
    ];

    for (const path of cases) {
      const res = await fetchBadge(path, env);
      expect(res.status).toBe(200);
      expect(res.headers.get("cache-control")).toBe("no-store");
      expect(res.headers.get("content-security-policy")).toBe(
        "default-src 'none'; style-src 'unsafe-inline'; sandbox",
      );
      const svg = await res.text();
      expect(svg).toContain("中转雷达");
      expect(svg).toContain("状态待核");
      expect(svg).not.toContain("黑名单泄露站名");
      expect(svg).not.toContain("隐藏站点名称");
      expect(svg).not.toContain("已关停站点名称");
      expect(svg).not.toContain("fraud-station");
      expect(svg).not.toContain("<script");
      expect(svg).not.toContain("onload=");
      expect(svg).not.toContain("unknown-station");
    }
  });

  it("applies honest uptime thresholds, fallback without 30d uptime, and strict XML escaping + 18-char cap", async () => {
    const { env } = makeMockEnv();
    mockStations.set("mid-uptime.example", {
      name: "中稳站点",
      status: "active",
      isFlagged: false,
      uptime30d: 89.2,
    });
    mockStations.set("low-uptime.example", {
      name: "波动站点",
      status: "active",
      isFlagged: false,
      uptime30d: 72.4,
    });
    mockStations.set("no-uptime.example", {
      name: '<script>"&\'超长站点名称测试1234567890</script>',
      status: "active",
      isFlagged: false,
      uptime30d: null,
    });

    const midRes = await fetchBadge("/badge/mid-uptime.example.svg", env);
    const midSvg = await midRes.text();
    expect(midSvg).toContain("已收录 · 30天可达 89%");
    expect(midSvg).toContain("#d97706");

    const lowRes = await fetchBadge("/badge/low-uptime.example.svg", env);
    const lowSvg = await lowRes.text();
    expect(lowSvg).toContain("已收录 · 30天可达 72%");
    expect(lowSvg).toContain("#e11d48");

    const noUptimeRes = await fetchBadge("/badge/no-uptime.example.svg", env);
    const noUptimeSvg = await noUptimeRes.text();
    expect(noUptimeSvg).toContain("中转雷达 · 已收录");
    expect(noUptimeSvg).toContain("#334155");
    expect(noUptimeSvg).not.toContain("<script>");
    expect(noUptimeSvg).toContain("&lt;script&gt;&quot;&amp;&#39;");
    // 18 chars max: `<script>"&'超长站点名称测` (18 chars) — `试1234567890` must be truncated
    expect(noUptimeSvg).not.toContain("1234567890");
  });

  it("renders flagged active station as 风险观察 with no-store even when ?kind=sponsored is passed", async () => {
    const { env } = makeMockEnv({
      sponsoredRow: { expires_at: "2099-01-01T00:00:00Z" },
    });
    mockStations.set("flagged.example", {
      name: "预警观察站",
      status: "active",
      isFlagged: true,
      uptime30d: 99,
    });

    const token = await encodeSiteToken("flagged.example", env);
    const res = await fetchBadge(`/badge/${encodeURIComponent(token)}.svg?kind=sponsored`, env);
    expect(res.status).toBe(200);
    expect(res.headers.get("cache-control")).toBe("no-store");
    const svg = await res.text();
    expect(svg).toContain("预警观察站");
    expect(svg).toContain("中转雷达 · 风险观察");
    expect(svg).toContain("#d97706");
    expect(svg).not.toContain("站长送测");
  });

  it("handles ?kind=sponsored with D1 fallback and gracefully ignores missing probe_measurements table", async () => {
    const { env: missingTableEnv } = makeMockEnv({
      d1Stations: {
        "d1-only.example": {
          name: "D1直查站",
          status: "active",
          is_flagged: 0,
          uptime_30d: 96.4,
        },
      },
      sponsoredRow: "MISSING_TABLE",
    });

    const fallbackRes = await fetchBadge("/badge/d1-only.example.svg?kind=sponsored", missingTableEnv);
    expect(fallbackRes.status).toBe(200);
    const fallbackSvg = await fallbackRes.text();
    expect(fallbackSvg).toContain("D1直查站");
    expect(fallbackSvg).toContain("已收录 · 30天可达 96%");
    expect(fallbackSvg).not.toContain("站长送测");

    const { env: sponsoredEnv, spies: sponsoredSpies } = makeMockEnv({
      d1Stations: {
        "sponsored.example": {
          name: "送测演示站",
          status: "active",
          is_flagged: 0,
          uptime_30d: 99.1,
        },
      },
      sponsoredRow: { expires_at: "2099-01-01T00:00:00Z" },
    });

    const spToken = await encodeSiteToken("sponsored.example", sponsoredEnv);
    const spRes = await fetchBadge(`/badge/${encodeURIComponent(spToken)}.svg?kind=sponsored`, sponsoredEnv);
    expect(spRes.status).toBe(200);
    const spSvg = await spRes.text();
    expect(spSvg).toContain("送测演示站");
    expect(spSvg).toContain("站长送测 · 见详页");
    expect(spSvg).toContain("#2563eb");
    expect(spRes.headers.get("cache-control")).toBe("public, max-age=300, s-maxage=900");
    const pmSql = sponsoredSpies.sqlQueries.find((q) => q.includes("FROM probe_measurements")) || "";
    expect(pmSql).toContain("probe_measurement_revocations");
    expect(pmSql).toContain("rev.revocation_id IS NULL");
    expect(pmSql).toContain("pm.expires_at > ?");

    const { env: revokedOrExpiredEnv } = makeMockEnv({
      d1Stations: {
        "expired.example": {
          name: "已过期送测站",
          status: "active",
          is_flagged: 0,
          uptime_30d: 97.2,
        },
      },
      sponsoredRow: null,
    });
    const expRes = await fetchBadge("/badge/expired.example.svg?kind=sponsored", revokedOrExpiredEnv);
    expect(expRes.status).toBe(200);
    const expSvg = await expRes.text();
    expect(expSvg).toContain("已过期送测站");
    expect(expSvg).toContain("已收录 · 30天可达 97%");
    expect(expSvg).not.toContain("站长送测");
  });

  it("wires /api/v1/badge/:slug and legacy /api/badge/:slug redirect through default app export in index.ts", async () => {
    const { env } = makeMockEnv();
    mockStations.set("mounted.example", {
      name: "主路由站",
      status: "active",
      isFlagged: false,
      uptime30d: 98.4,
    });
    const token = await encodeSiteToken("mounted.example", env);

    const res = await app.fetch(
      new Request(`https://agentied.work/api/v1/badge/${encodeURIComponent(token)}.svg`, {
        headers: { "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0" },
      }),
      env,
    );
    expect(res.status).toBe(200);
    expect(res.headers.get("content-security-policy")).toBe(
      "default-src 'none'; style-src 'unsafe-inline'; sandbox",
    );
    const svg = await res.text();
    expect(svg).toContain("主路由站");
    expect(svg).toContain("已收录 · 30天可达 98%");
    expect(svg).not.toContain("mounted.example");

    const legacy = await app.fetch(
      new Request(`https://agentied.work/api/badge/${encodeURIComponent(token)}.svg`, {
        redirect: "manual",
        headers: { "User-Agent": "Mozilla/5.0 Chrome/131.0.0.0" },
      }),
      env,
    );
    expect(legacy.status).toBe(301);
    expect(legacy.headers.get("location")).toContain("/api/v1/badge/");
  });
});
