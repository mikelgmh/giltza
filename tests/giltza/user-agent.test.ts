import { describe, expect, test } from "bun:test";
import { parseUserAgent } from "@/shared/user-agent";

describe("parseUserAgent", () => {
  test("detects chrome on windows", () => {
    const r = parseUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36",
    );
    expect(r).toEqual({ browser: "Chrome", os: "Windows" });
  });

  test("detects safari on iphone", () => {
    const r = parseUserAgent(
      "Mozilla/5.0 (iPhone; CPU iPhone OS 17_2 like Mac OS X) AppleWebKit/605.1.15 (KHTML, like Gecko) Version/17.2 Mobile/15E148 Safari/604.1",
    );
    expect(r).toEqual({ browser: "Safari", os: "iOS" });
  });

  test("detects edge without confusing it with chrome", () => {
    const r = parseUserAgent(
      "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/120.0.0.0 Safari/537.36 Edg/120.0.0.0",
    );
    expect(r.browser).toBe("Edge");
  });

  test("returns nulls for empty or unknown agents", () => {
    expect(parseUserAgent("")).toEqual({ browser: null, os: null });
    expect(parseUserAgent("SomeBot/1.0").os).toBeNull();
  });
});
