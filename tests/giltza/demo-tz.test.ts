import { describe, it, expect } from "bun:test";
import { fmtDbUtc, parseDbUtc, parseDbLocal, appendActivity, loadStore } from "@/demo/lib/store";

// Demo DB-convention timestamps (linkIssuedAt, activity, tokens, …) are UTC
// walls, like production `datetime('now')`; shared consumers parse them as
// UTC. Guest expiresAt/schedules stay LOCAL walls. These pins must pass
// under TZ=Europe/Madrid, TZ=America/New_York and TZ=UTC alike — under a
// non-UTC TZ a local-wall producer would shift every assertion by the offset.

describe("demo producer TZ convention", () => {
  it("fmtDbUtc formats UTC getters regardless of process TZ", () => {
    expect(fmtDbUtc(new Date(Date.UTC(2026, 0, 15, 13, 5, 9)))).toBe("2026-01-15 13:05:09");
    expect(parseDbUtc("2026-01-15 13:05:09")?.getTime()).toBe(Date.UTC(2026, 0, 15, 13, 5, 9));
  });

  it("appendActivity stamps a UTC wall (parses back to ~now)", () => {
    const fakeStore: any = { activity: [], nextActivityId: 1 };
    const before = Date.now();
    appendActivity(fakeStore, {
      guestSlug: "x",
      entityId: "lock.front_door",
      success: true,
      errorCode: "ok_verified",
      deviceLabel: null,
      ip: "127.0.0.1",
    });
    const after = Date.now();
    const parsed = parseDbUtc(fakeStore.activity[0].createdAt)!;
    expect(parsed).not.toBeNull();
    // Second precision: within [before - 1s, after].
    expect(parsed.getTime()).toBeGreaterThanOrEqual(before - 1000);
    expect(parsed.getTime()).toBeLessThanOrEqual(after);
  });

  it("seeded linkIssuedAt is a UTC wall of the intended local seed time", () => {
    const store = loadStore();
    const ana = store.guests[0]!;
    const issued = parseDbUtc(ana.linkIssuedAt)!;
    expect(issued).not.toBeNull();
    // Seed intent: 21 days ago at 10:15 local. A local-wall producer parsed
    // as UTC would land on a different local time in any non-UTC TZ.
    expect(issued.getHours()).toBe(10);
    expect(issued.getMinutes()).toBe(15);
    expect(ana.createdAt).toBe(ana.linkIssuedAt);
  });

  it("guest expiresAt stays a LOCAL wall (Marta seed: 20:00 local)", () => {
    const store = loadStore();
    const marta = store.guests[2]!;
    const exp = parseDbLocal(marta.expiresAt)!;
    expect(exp).not.toBeNull();
    expect(exp.getHours()).toBe(20);
    expect(exp.getMinutes()).toBe(0);
  });
});
