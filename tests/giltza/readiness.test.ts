import { describe, expect, test, beforeAll, afterAll } from "bun:test";

// Same DB file as the rest of the suite (process-wide singleton connection).
process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = "test.sqlite";

const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

beforeAll(async () => {
  // Pin HA aside (empty env + empty DB config) so the probe answers
  // "unconfigured" immediately instead of dialling a stub left by other files.
  delete process.env.HA_URL;
  delete process.env.HA_TOKEN;
  const { setConfig } = await import("@/db");
  await setConfig("ha_url", "");
  await setConfig("ha_token", "");
});

afterAll(async () => {
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  try {
    const { setConfig } = await import("@/db");
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
    await setConfig("cron_last_run_at", "");
  } catch {}
});

describe("assessReadiness (pure)", () => {
  test("ready only when DB + cron + HA all pass", async () => {
    const { assessReadiness } = await import("@/shared/status-api");
    const { assessCronHeartbeat } = await import("@/shared/cron-status");
    const now = Date.now();
    const freshCron = assessCronHeartbeat(new Date(now).toISOString(), now);
    const staleCron = assessCronHeartbeat(null, now);

    expect(assessReadiness(true, true, freshCron)).toEqual({
      ready: true,
      db: true,
      ha: true,
      cron: freshCron,
    });
    expect(assessReadiness(false, true, freshCron).ready).toBe(false);
    expect(assessReadiness(true, false, freshCron).ready).toBe(false);
    expect(assessReadiness(true, true, staleCron).ready).toBe(false);
  });
});

describe("buildStatus readiness (T17)", () => {
  test("DB up + fresh cron + HA unconfigured: db/cron ok, ha not, ready false", async () => {
    const { buildStatus } = await import("@/shared/status-api");
    const { assessCronHeartbeat } = await import("@/shared/cron-status");
    const status = await buildStatus({
      pingDb: async () => true,
      readCronHeartbeat: async () => assessCronHeartbeat(new Date().toISOString()),
    });
    expect(status.readiness.db).toBe(true);
    expect(status.readiness.cron.ok).toBe(true);
    expect(status.readiness.ha).toBe(false); // no HA configured in the test env
    expect(status.haConnected).toBe(false);
    expect(status.ready).toBe(false);
    expect(status.readiness.ready).toBe(false);
    // Counters come from the real (up) test database.
    expect(typeof status.counts.guests).toBe("number");
  });

  test("DB down (injected probe): ready false with zeroed counters, no throw", async () => {
    const { buildStatus } = await import("@/shared/status-api");
    const { assessCronHeartbeat } = await import("@/shared/cron-status");
    const status = await buildStatus({
      pingDb: async () => false,
      readCronHeartbeat: async () => assessCronHeartbeat(new Date().toISOString()),
    });
    expect(status.ready).toBe(false);
    expect(status.readiness).toMatchObject({ ready: false, db: false, ha: false });
    expect(status.counts).toEqual({ guests: 0, activeGuests: 0, devices: 0, todayAccesses: 0 });
  });

  test("real pingDb answers against the test database", async () => {
    const { pingDb } = await import("@/db");
    expect(await pingDb()).toBe(true);
    expect(await pingDb(5_000)).toBe(true);
  });

  test("anonymous callers get no readiness detail (status stays authenticated)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/status");
    const res = (await GET({
      request: new Request("http://localhost/api/giltza/status"),
      cookies: { get: () => undefined },
      clientAddress: "203.0.113.9",
    } as any)) as Response;
    expect(res.status).toBe(403);
    const body = (await res.json()) as any;
    expect(body).toEqual({ error: "Forbidden" });
    expect(body.ready).toBeUndefined();
    expect(body.readiness).toBeUndefined();
  });
});
