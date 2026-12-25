import { describe, it, expect } from "bun:test";
import {
  DISCOVERY_DOMAINS,
  discFilterOptions,
  discCountFor,
  resolveDiscoveryMeta,
} from "@/web/lib/discovery";

// B09 client contract: 10 map domains, server total/domainCounts (absent
// domain key = 0), graceful fallback for pre-B09 payloads.

const CANDIDATES = [
  { domain: "lock" }, { domain: "lock" }, { domain: "button" }, { domain: "switch" },
  { domain: "cover" }, { domain: "scene" }, { domain: "automation" },
  { domain: "input_boolean" }, { domain: "script" }, { domain: "valve" },
  { domain: "input_button" }, { domain: "lock" },
];

describe("discovery domain filters (B09)", () => {
  it("offers all 10 Backend map domains plus all", () => {
    expect(DISCOVERY_DOMAINS).toEqual([
      "button", "lock", "switch", "cover", "scene",
      "automation", "input_boolean", "script", "valve", "input_button",
    ]);
    const opts = discFilterOptions();
    expect(opts.map((o) => o.value)).toEqual(["all", ...DISCOVERY_DOMAINS]);
    expect(opts.map((o) => o.labelKey)).toContain("c.disc.filter.input_boolean");
  });

  it("uses server total/domainCounts verbatim; absent domain = 0", () => {
    const meta = resolveDiscoveryMeta({
      candidates: CANDIDATES,
      total: 12,
      domainCounts: { lock: 3, button: 1 },
    });
    expect(meta.total).toBe(12);
    expect(discCountFor("all", meta.total, meta.domainCounts)).toBe(12);
    expect(discCountFor("lock", meta.total, meta.domainCounts)).toBe(3);
    expect(discCountFor("valve", meta.total, meta.domainCounts)).toBe(0);
    expect(discCountFor("input_button", meta.total, meta.domainCounts)).toBe(0);
  });

  it("every mocked 10-domain candidate is reachable with its correct count (visible page of 5 cannot hide counts)", () => {
    const meta = resolveDiscoveryMeta({ candidates: CANDIDATES });
    for (const d of DISCOVERY_DOMAINS) {
      expect(discCountFor(d, meta.total, meta.domainCounts)).toBeGreaterThan(0);
    }
    expect(discCountFor("lock", meta.total, meta.domainCounts)).toBe(3);
    expect(meta.total).toBe(12);
  });

  it("pre-B09 payload (no total/domainCounts) derives both from candidates", () => {
    const meta = resolveDiscoveryMeta({ candidates: CANDIDATES.slice(0, 2) });
    expect(meta.total).toBe(2);
    expect(meta.domainCounts).toEqual({ lock: 2 });
  });
});
