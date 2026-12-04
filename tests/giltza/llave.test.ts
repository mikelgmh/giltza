import { describe, it, expect } from "bun:test";
import {
  computeGuestExpiry,
  validateOpenBody,
  findExpiredGuestSlugs,
  formatDbDatetime,
} from "@/shared/giltza";

describe("computeGuestExpiry", () => {
  const now = new Date(2026, 5, 15, 12, 0, 0); // 2026-06-15 12:00 local

  it("24h adds exactly one day", () => {
    const r = computeGuestExpiry("24h", { now });
    expect(r.expiresAt).toBe("2026-06-16 12:00:00");
    expect(r.expiresLabel).toBe("En 24 horas");
  });

  it("today22 targets 22:00 the same day", () => {
    const r = computeGuestExpiry("today22", { now });
    expect(r.expiresAt).toBe("2026-06-15 22:00:00");
    expect(r.expiresLabel).toBe("Hoy hasta las 22:00");
  });

  it("today22 rolls over to tomorrow after 22:00", () => {
    const late = new Date(2026, 5, 15, 23, 30, 0);
    const r = computeGuestExpiry("today22", { now: late });
    expect(r.expiresAt).toBe("2026-06-16 22:00:00");
    expect(r.expiresLabel).toBe("Mañana hasta las 22:00");
  });

  it("7d adds seven days", () => {
    const r = computeGuestExpiry("7d", { now });
    expect(r.expiresAt).toBe("2026-06-22 12:00:00");
    expect(r.expiresLabel).toBe("En 7 días");
  });

  it("permanent has no expiry", () => {
    const r = computeGuestExpiry("permanent", { now });
    expect(r.expiresAt).toBeNull();
    expect(r.expiresLabel).toBe("Permanente");
  });

  it("custom normalizes an ISO datetime", () => {
    const r = computeGuestExpiry("custom", { expiresAt: "2026-12-24T18:30:00" });
    expect(r.expiresAt).toBe("2026-12-24 18:30:00");
    expect(r.expiresLabel).toBe("Personalizado");
  });

  it("custom throws without expiresAt or with garbage", () => {
    expect(() => computeGuestExpiry("custom", {})).toThrow();
    // @ts-expect-error testing invalid input
    expect(() => computeGuestExpiry("custom", { expiresAt: "not-a-date" })).toThrow();
  });

  it("unknown preset throws", () => {
    // @ts-expect-error testing invalid input
    expect(() => computeGuestExpiry("forever", {})).toThrow();
  });
});

describe("formatDbDatetime", () => {
  it("round-trips through the DB format", () => {
    expect(formatDbDatetime(new Date(2026, 0, 2, 3, 4, 5))).toBe("2026-01-02 03:04:05");
  });
});

describe("validateOpenBody", () => {
  it("accepts a complete body", () => {
    const r = validateOpenBody({ slug: "ana-1a2b", deviceKey: "k", entity_id: "lock.x" });
    expect(r.ok).toBe(true);
    if (r.ok) {
      expect(r.value.slug).toBe("ana-1a2b");
    }
  });

  it("accepts snake_case device_key", () => {
    const r = validateOpenBody({ slug: "a", device_key: "k", entity_id: "lock.x" });
    expect(r.ok).toBe(true);
  });

  it("rejects missing fields", () => {
    expect(validateOpenBody({}).ok).toBe(false);
    expect(validateOpenBody({ slug: "a", entity_id: "lock.x" }).ok).toBe(false);
    expect(validateOpenBody({ slug: "a", deviceKey: "k" }).ok).toBe(false);
    expect(validateOpenBody({ slug: "  ", deviceKey: "k", entity_id: "lock.x" }).ok).toBe(false);
  });

  it("rejects non-objects and wrong types", () => {
    expect(validateOpenBody(null).ok).toBe(false);
    expect(validateOpenBody("slug").ok).toBe(false);
    // @ts-expect-error testing invalid input
    expect(validateOpenBody({ slug: 123, deviceKey: "k", entity_id: "lock.x" }).ok).toBe(false);
  });
});

describe("findExpiredGuestSlugs", () => {
  const now = new Date("2026-06-15T12:00:00");

  it("returns only active guests past expires_at", () => {
    const guests = [
      { slug: "past-1111", active: 1, expiresAt: "2020-01-01 00:00:00" },
      { slug: "future-2222", active: 1, expiresAt: "2030-01-01 00:00:00" },
      { slug: "inactive-3333", active: 0, expiresAt: "2020-01-01 00:00:00" },
      { slug: "permanent-4444", active: 1, expiresAt: null },
    ];
    expect(findExpiredGuestSlugs(guests, now)).toEqual(["past-1111"]);
  });

  it("supports snake_case expires_at", () => {
    expect(
      findExpiredGuestSlugs([{ slug: "s-0000", active: 1, expires_at: "2020-01-01 00:00:00" }], now),
    ).toEqual(["s-0000"]);
  });

  it("never flags schedules alone (per-request evaluation)", () => {
    // No expires_at → not the cron's business, even if "expired" by schedule
    expect(findExpiredGuestSlugs([{ slug: "sched-1", active: 1, expiresAt: null }], now)).toEqual([]);
  });
});
