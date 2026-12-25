import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  getRecentLogs,
  type Guest,
  type Entity,
} from "@/db";
import { expectedStateAfter, VERIFY_TIMEOUTS } from "@/shared/ha-client";

// B05 acceptance (T5) against SIMULATED HA only (stubbed global fetch):
//  - HA accepts + state changes to expected  => verified, exactly 1 service call
//  - HA accepts + state does NOT change      => accepted_unverified, exactly 1 call
//  - momentary domain (button.press)         => accepted_unverified, no states fetch
//  - already in expected state               => accepted_unverified (no change observed)
//  - HA rejects                              => generic error (B06), fine code in log
// Verification only READS /api/states; it never re-actuates and never blocks
// the action: the prior capture is best-effort under VERIFY_TIMEOUTS.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let statesCalls = 0;
// Simulated HA world, mutated by the fake service responder:
let stubEntityId = "";
let stubState = "unknown";
let onService: ((url: string) => Response) | null = null;

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    // B08 notifications are not actuations: answer them uncounted.
    if (url.includes("/api/services/notify/")) {
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      return onService ? onService(url) : new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      statesCalls++;
      return new Response(
        JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]),
        { status: 200 },
      );
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  try {
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
  } catch {}
});

interface Setup {
  guest: Guest;
  entity: Entity;
  key: string;
  ip: string;
}

async function makeSetup(domain: string, service: string): Promise<Setup> {
  const entity = await createEntity(`Puerta ${domain}`, uniq(`${domain}.b05`), domain, service);
  const guest = await createGuest({
    name: "B05 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `b05-device-${guest.slug}`;
  await registerDevice(guest.slug, key, { label: "Móvil B05" });
  stubEntityId = entity.entity_id;
  return { guest, entity: entity as Entity, key, ip: `10.9.${n++}.11` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.guest.slug);
  await deleteEntity(s.entity.id);
  onService = null;
}

async function callOpen(s: Setup) {
  const { POST } = await import("@/web/pages/api/giltza/open");
  const req = new Request("http://localhost/api/giltza/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: s.guest.slug, deviceKey: s.key, entity_id: s.entity.entity_id }),
  });
  const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

async function latestLogFor(s: Setup) {
  const logs = await getRecentLogs(100);
  return logs.find((l) => l.guestSlug === s.guest.slug && l.entityId === s.entity.entity_id);
}

describe("expectedStateAfter by domain/service (B05 expectations)", () => {
  test("stateful domains map to their observable post-state", () => {
    expect(expectedStateAfter("lock", "unlock")).toBe("unlocked");
    expect(expectedStateAfter("lock", "open")).toBe("unlocked");
    expect(expectedStateAfter("lock", "lock")).toBe("locked");
    expect(expectedStateAfter("cover", "open_cover")).toBe("open");
    expect(expectedStateAfter("cover", "close_cover")).toBe("closed");
    expect(expectedStateAfter("switch", "turn_on")).toBe("on");
    expect(expectedStateAfter("switch", "turn_off")).toBe("off");
    expect(expectedStateAfter("input_boolean", "turn_on")).toBe("on");
    expect(expectedStateAfter("valve", "open")).toBe("open");
    expect(expectedStateAfter("valve", "close")).toBe("closed");
  });

  test("momentary/transient/unknown degrade to null (never simulated verified)", () => {
    expect(expectedStateAfter("button", "press")).toBeNull();
    expect(expectedStateAfter("input_button", "press")).toBeNull();
    expect(expectedStateAfter("automation", "trigger")).toBeNull();
    expect(expectedStateAfter("scene", "turn_on")).toBeNull();
    expect(expectedStateAfter("script", "turn_on")).toBeNull();
    expect(expectedStateAfter("lock", "toggle")).toBeNull();
    expect(expectedStateAfter("cover", "stop_cover")).toBeNull();
    expect(expectedStateAfter("switch", "toggle")).toBeNull();
    expect(expectedStateAfter("whatever", "turn_on")).toBeNull();
  });

  test("verify budgets are the declared bounded values", () => {
    expect(VERIFY_TIMEOUTS).toEqual({ priorFetchMs: 2_000, deadlineMs: 2_500, intervalMs: 500, pollFetchMs: 1_500 });
  });
});

describe("POST /api/giltza/open verified opening (B05, simulated HA)", () => {
  test("accepts + state changes locked->unlocked => verified, exactly 1 service call", async () => {
    const s = await makeSetup("lock", "unlock");
    stubState = "locked";
    onService = () => {
      stubState = "unlocked"; // simulated door actually moves
      return new Response("{}", { status: 200 });
    };
    try {
      const svcBefore = serviceCalls;
      const { status, body } = await callOpen(s);
      expect(status).toBe(200);
      expect(body.success).toBe(true);
      expect(body.verified).toBe(true);
      expect(body.verification).toBe("verified");
      expect(serviceCalls).toBe(svcBefore + 1); // exactly one actuation, never re-acted

      const row = await latestLogFor(s);
      expect(row!.success).toBe(1);
      expect(row!.errorCode).toBe("ok_verified");
      expect(row!.deviceLabel).toBe("Móvil B05");
    } finally {
      await cleanup(s);
    }
  });

  test("accepts WITHOUT state change => accepted_unverified, exactly 1 service call", async () => {
    const s = await makeSetup("lock", "unlock");
    stubState = "locked";
    onService = () => new Response("{}", { status: 200 }); // HA accepts, door stuck
    try {
      const svcBefore = serviceCalls;
      const started = Date.now();
      const { status, body } = await callOpen(s);
      const elapsed = Date.now() - started;
      expect(status).toBe(200); // accepted is still success — never blocked
      expect(body.verified).toBe(false);
      expect(body.verification).toBe("accepted_unverified");
      expect(serviceCalls).toBe(svcBefore + 1);
      // Bounded poll: gave up around the declared deadline, did not hang.
      expect(elapsed).toBeLessThan(VERIFY_TIMEOUTS.deadlineMs + 2_000);

      const row = await latestLogFor(s);
      expect(row!.success).toBe(1);
      expect(row!.errorCode).toBe("ok_unverified");
    } finally {
      await cleanup(s);
    }
  }, 15_000);

  test("switch turn_on off->on => verified", async () => {
    const s = await makeSetup("switch", "turn_on");
    stubState = "off";
    onService = () => {
      stubState = "on";
      return new Response("{}", { status: 200 });
    };
    try {
      const { body } = await callOpen(s);
      expect(body.verified).toBe(true);
      expect(body.verification).toBe("verified");
      expect((await latestLogFor(s))!.errorCode).toBe("ok_verified");
    } finally {
      await cleanup(s);
    }
  });

  test("button press (momentary): unverified WITHOUT any states fetch, 1 service call", async () => {
    const s = await makeSetup("button", "press");
    stubState = "unknown";
    onService = () => new Response("{}", { status: 200 });
    try {
      const svcBefore = serviceCalls;
      const statesBefore = statesCalls;
      const { status, body } = await callOpen(s);
      expect(status).toBe(200);
      expect(body.verified).toBe(false);
      expect(body.verification).toBe("accepted_unverified");
      expect(serviceCalls).toBe(svcBefore + 1);
      expect(statesCalls).toBe(statesBefore); // no expectation => no prior capture, no poll
      expect((await latestLogFor(s))!.errorCode).toBe("ok_unverified");
    } finally {
      await cleanup(s);
    }
  });

  test("already in expected state (cover open, open_cover no-op) => unverified (no change observed)", async () => {
    const s = await makeSetup("cover", "open_cover");
    stubState = "open";
    onService = () => new Response("{}", { status: 200 });
    try {
      const { status, body } = await callOpen(s);
      expect(status).toBe(200);
      expect(body.verified).toBe(false);
      expect(body.verification).toBe("accepted_unverified");
      expect((await latestLogFor(s))!.errorCode).toBe("ok_unverified");
    } finally {
      await cleanup(s);
    }
  });

  test("HA rejects (500): generic guest error, fine code in log, exactly 1 service call", async () => {
    const s = await makeSetup("lock", "unlock");
    stubState = "locked";
    onService = () => new Response("boom-secret", { status: 500 });
    try {
      const svcBefore = serviceCalls;
      const { status, body } = await callOpen(s);
      expect(status).toBe(500);
      expect(body.error).toBe("Home Assistant could not complete the action");
      expect(body.verified).toBeUndefined();
      expect(serviceCalls).toBe(svcBefore + 1);
      const row = await latestLogFor(s);
      expect(row!.success).toBe(0);
      expect(row!.errorCode).toBe("ha_error");
    } finally {
      await cleanup(s);
    }
  });
});
