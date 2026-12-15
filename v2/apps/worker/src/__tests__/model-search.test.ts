import { describe, expect, it } from "vitest";
import { buildSqlModelSearchPredicate, scoreModelMatch, tokenizeModelQuery } from "../lib/model-search.js";

describe("model-search tokenized & alias matching", () => {
  const models = [
    {
      slug: "claude-sonnet-5-5",
      canonical: "claude-sonnet-5-5",
      displayName: "Claude Sonnet 5.5",
      isFlagship: 1,
      stationCount: 3249,
    },
    {
      slug: "gemini-nano-banana-3",
      canonical: "gemini-nano-banana-3",
      displayName: "gemini-nano-banana-3",
      isFlagship: 0,
      stationCount: 86,
    },
    {
      slug: "nano-banana-2",
      canonical: "nano-banana-2",
      displayName: "nano-banana-2",
      isFlagship: 0,
      stationCount: 514,
    },
    {
      slug: "nano-banana-pro",
      canonical: "nano-banana-pro",
      displayName: "nano-banana-pro",
      isFlagship: 0,
      stationCount: 516,
    },
  ];

  it("tokenizes alphanumeric boundaries like 'nano ban3' into ['nano', 'ban', '3']", () => {
    expect(tokenizeModelQuery("nano ban3")).toEqual(["nano", "ban", "3"]);
    expect(tokenizeModelQuery("香蕉3")).toEqual(["banana", "3"]);
  });

  it("matches 'nano ban3' -> gemini-nano-banana-3 and excludes unrelated models", () => {
    const matched = models
      .map((m) => ({ m, s: scoreModelMatch(m, "nano ban3") }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || b.m.stationCount - a.m.stationCount);
    expect(matched.map((x) => x.m.slug)).toEqual(["gemini-nano-banana-3"]);
  });

  it("matches 'nano banana' and '香蕉' across nano-banana variants sorted by stationCount", () => {
    const m1 = models
      .map((m) => ({ m, s: scoreModelMatch(m, "nano banana") }))
      .filter((x) => x.s > 0)
      .sort((a, b) => b.s - a.s || b.m.stationCount - a.m.stationCount);
    expect(m1.length).toBe(3);
    expect(m1[0]?.m.slug).toBe("nano-banana-pro");

    const m2 = models
      .map((m) => ({ m, s: scoreModelMatch(m, "香蕉") }))
      .filter((x) => x.s > 0);
    expect(m2.length).toBe(3);
  });

  it("builds multi-token SQL LIKE predicates for D1 fallback", () => {
    const pred = buildSqlModelSearchPredicate("nano ban3");
    expect(pred).not.toBeNull();
    expect(pred!.params).toEqual(["%nano%", "%nano%", "%nano%", "%ban%", "%ban%", "%ban%", "%3%", "%3%", "%3%"]);
  });
});
