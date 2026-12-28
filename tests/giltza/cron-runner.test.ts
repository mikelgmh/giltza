import { describe, expect, test, afterAll } from "bun:test";

// Same DB file as the rest of the suite (process-wide singleton connection).
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = "test.sqlite";

afterAll(async () => {
  try {
    const { setConfig } = await import("@/db");
    await setConfig("cron_last_run_at", "");
  } catch {}
});

describe("createCronRunner overlap guard + heartbeat (T17)", () => {
  test("a tick requested while one is in flight is skipped, never stacked", async () => {
    const { createCronRunner } = await import("@/cron");
    let release!: () => void;
    const gate = new Promise<void>((r) => {
      release = r;
    });
    let calls = 0;
    const successes: Date[] = [];
    const runner = createCronRunner({
      tick: async () => {
        calls++;
        await gate;
      },
      onSuccess: (at) => {
        successes.push(at);
      },
    });

    const first = runner.runOnce();
    expect(runner.isRunning()).toBe(true);
    expect(await runner.runOnce()).toBe("skipped");
    expect(calls).toBe(1);

    release();
    expect(await first).toBe("ran");
    expect(runner.isRunning()).toBe(false);
    expect(runner.lastSuccessAt()).toBeInstanceOf(Date);
    expect(successes).toHaveLength(1);
    expect(successes[0]).toBe(runner.lastSuccessAt());
  });

  test("a throwing tick fails without heartbeat; the next success stamps it", async () => {
    const { createCronRunner } = await import("@/cron");
    let attempts = 0;
    const errors: unknown[] = [];
    const successes: Date[] = [];
    const runner = createCronRunner({
      tick: async () => {
        attempts++;
        if (attempts === 1) throw new Error("db down");
      },
      onError: (e) => {
        errors.push(e);
      },
      onSuccess: (at) => {
        successes.push(at);
      },
    });

    expect(await runner.runOnce()).toBe("failed");
    expect(runner.lastSuccessAt()).toBeNull();
    expect(successes).toHaveLength(0);
    expect(errors).toHaveLength(1);

    expect(await runner.runOnce()).toBe("ran");
    expect(runner.lastSuccessAt()).toBeInstanceOf(Date);
    expect(successes).toHaveLength(1);
  });

  test("start/stop drive ticks on the interval without overlap", async () => {
    const { createCronRunner } = await import("@/cron");
    let calls = 0;
    const runner = createCronRunner({
      intervalMs: 10,
      tick: async () => {
        calls++;
        await new Promise((r) => setTimeout(r, 35)); // slower than interval
      },
    });
    runner.start();
    await new Promise((r) => setTimeout(r, 90));
    runner.stop();
    const atStop = calls;
    expect(atStop).toBeGreaterThanOrEqual(1);
    // The in-flight tick may finish after stop(), but no new ticks start.
    await new Promise((r) => setTimeout(r, 60));
    expect(calls).toBe(atStop);
  });
});

describe("cron heartbeat assessment (pure + persisted)", () => {
  test("fresh / stale / missing / garbage / clock-skew cases", async () => {
    const { assessCronHeartbeat, CRON_HEARTBEAT_STALE_MS } = await import("@/shared/cron-status");
    const now = Date.parse("2026-12-28T12:00:00.000Z");

    const fresh = assessCronHeartbeat(new Date(now - 5_000).toISOString(), now);
    expect(fresh).toEqual({
      lastRunAt: new Date(now - 5_000).toISOString(),
      ageMs: 5_000,
      staleAfterMs: CRON_HEARTBEAT_STALE_MS,
      ok: true,
    });

    const stale = assessCronHeartbeat(new Date(now - CRON_HEARTBEAT_STALE_MS - 1).toISOString(), now);
    expect(stale.ok).toBe(false);
    expect(stale.ageMs).toBe(CRON_HEARTBEAT_STALE_MS + 1);

    expect(assessCronHeartbeat(null, now)).toEqual({
      lastRunAt: null,
      ageMs: null,
      staleAfterMs: CRON_HEARTBEAT_STALE_MS,
      ok: false,
    });
    expect(assessCronHeartbeat("not-a-date", now).ok).toBe(false);
    expect(assessCronHeartbeat("", now).ok).toBe(false);

    const skewed = assessCronHeartbeat(new Date(now + 60_000).toISOString(), now);
    expect(skewed.ok).toBe(true);
    expect(skewed.ageMs).toBe(0);
  });

  test("record + read round-trips through the config table", async () => {
    const { recordCronHeartbeatSuccess, readCronHeartbeat } = await import("@/shared/cron-status");
    const { setConfig } = await import("@/db");

    expect(await recordCronHeartbeatSuccess()).toBe(true);
    const fresh = await readCronHeartbeat();
    expect(fresh.ok).toBe(true);
    expect(fresh.lastRunAt).not.toBeNull();
    expect(fresh.ageMs).not.toBeNull();
    expect(fresh.ageMs!).toBeLessThan(10_000);

    await setConfig("cron_last_run_at", new Date(Date.now() - 3_600_000).toISOString());
    const stale = await readCronHeartbeat();
    expect(stale.ok).toBe(false);
    expect(stale.ageMs!).toBeGreaterThanOrEqual(3_600_000);
  });
});
