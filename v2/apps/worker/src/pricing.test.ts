import { describe, expect, it } from "vitest";
import {
  blendCache,
  blendChat,
  fmtDiscountZh,
  fmtMoney,
  fmtRank,
  fmtSecZh,
  fmtTenBudget,
  monthlyEstimateCny,
  savingsPct,
} from "@relay/shared";
import { isPrivateHost, timingSafeEqual } from "./env.js";

describe("@relay/shared pricing & consumer formatters", () => {
  it("matches canonical PricingMath formulas exactly", () => {
    expect(blendChat(2.09, 10.4)).toBeCloseTo((3 * 2.09 + 10.4) / 4, 6);
    expect(blendCache(2.09, 10.4, 0.1043)).toBeCloseTo(0.7 * 0.1043 + 0.2 * 2.09 + 0.1 * 10.4, 6);
    expect(monthlyEstimateCny(2.09, 10.4, 0.1043)).toBeCloseTo(
      3.6 * (0.5 * 2.09 + 0.5 * 0.1043) + 0.9 * 10.4,
      6,
    );
    expect(savingsPct(22, 133)).toBe(83);
  });

  it("formats consumer-facing metrics in plain Chinese without infra jargon", () => {
    expect(fmtSecZh(1588)).toBe("1.6秒");
    expect(fmtSecZh(20)).toBe("<0.1秒");
    expect(fmtTenBudget(100)).toBe("¥10约用3天");
    expect(fmtTenBudget(5)).toBe("¥10约用2.0个月");
    expect(fmtTenBudget(0.5)).toBe("¥10约用20个月");
    expect(fmtMoney(94.61)).toBe("¥94.61");
    expect(fmtMoney(187.4)).toBe("¥187");
    expect(fmtRank(13447)).toBe("Top 1.3万");
    expect(fmtDiscountZh(32)).toBe("约官网 3.2 折");
    expect(fmtDiscountZh(110)).toBe("官网 1.1 倍");
  });
});

describe("worker security helpers", () => {
  it("blocks private/loopback hosts against SSRF", () => {
    expect(isPrivateHost("localhost")).toBe(true);
    expect(isPrivateHost("127.0.0.1")).toBe(true);
    expect(isPrivateHost("169.254.169.254")).toBe(true);
    expect(isPrivateHost("10.0.0.5")).toBe(true);
    expect(isPrivateHost("192.168.1.1")).toBe(true);
    expect(isPrivateHost("172.20.0.1")).toBe(true);
    expect(isPrivateHost("dmxapi.com")).toBe(false);
    expect(isPrivateHost("api.openai.com")).toBe(false);
  });

  it("uses constant-time string comparison for ingest bearer tokens", async () => {
    expect(await timingSafeEqual("secret-token-123", "secret-token-123")).toBe(true);
    expect(await timingSafeEqual("secret-token-123", "secret-token-124")).toBe(false);
    expect(await timingSafeEqual("short", "longer-token")).toBe(false);
  });
});
