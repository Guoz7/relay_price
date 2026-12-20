import { describe, expect, it, vi } from "vitest";
import type { Env } from "../env.js";
import { encodeGoTicket } from "../lib/shield.js";
import { goRedirectRoutes } from "../routes/go.js";

vi.mock("../lib/snapshot.js", () => ({
  getSnapshotStationByDomain: async (_env: Env, domain: string) => ({
    name: domain,
    claudeMon: domain === "boundary.example" ? 15 : 14.99,
    offPct: 50,
    uptime30d: 99,
  }),
  loadCoreSnapshot: async () => ({
    flagships: [{ slug: "claude-sonnet-5-5", family: "claude", medianMonthlyCny: 100 }],
  }),
}));

async function visit(domain: string) {
  const env = { SHIELD_SECRET: "s5a-go-test-only-secret" } as Env;
  const ticket = await encodeGoTicket(domain, "", "198.51.100", env, 300);
  return goRedirectRoutes.fetch(new Request(`https://relay.example/go/${ticket}`, {
    headers: {
      "User-Agent": "Mozilla/5.0 (Windows NT 10.0; Win64; x64) Chrome/131.0.0.0 Safari/537.36",
      "CF-Connecting-IP": "198.51.100.9",
    },
  }), env);
}

describe("S5-A outbound price warning", () => {
  it("uses 15% consistently in the badge, reason and notice below the threshold", async () => {
    const response = await visit("low.example");
    expect(response.status).toBe(200);
    const html = await response.text();
    expect(html).toContain("极低价风险提示（&lt; 15% 中位价）");
    expect(html).toContain("Claude 报价处于极低价风险带（低于同模型市场中位价 15%）");
    expect(html).toContain("低于市场中位价 15% 的极低价通道");
    expect(html).not.toContain("30%");
  });

  it("does not flag a price equal to 15% of the median", async () => {
    const response = await visit("boundary.example");
    expect(response.status).toBe(302);
    expect(response.headers.get("location")).toBe("https://boundary.example");
  });
});
