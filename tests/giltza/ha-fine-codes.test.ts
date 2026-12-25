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

// B06 acceptance (T6): HA failures persist FINE codes (401/403/404/400/
// network/timeout distinguishable in the audit log) while the guest only
// ever receives a generic message — never the HA response excerpt.
//
// HARD RULE: the ONLY Home Assistant here is the stubbed global fetch.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const SECRET_MARKER = "HA-SECRET-EXCERPT-must-never-reach-guest";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };
let responder: (url: string) => Response = () => {
  throw new Error("responder not set");
};

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    // B08 notifications are not actuations: answer them uncounted (200).
    if (url.includes("/api/services/notify/")) return new Response("{}", { status: 200 });
    if (url.includes("/api/services/")) return responder(url);
    return new Response("stub: unexpected non-service call", { status: 404 });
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

async function makeSetup(): Promise<Setup> {
  const entity = await createEntity("Puerta B06", uniq("lock.b06"), "lock", "unlock");
  const guest = await createGuest({
    name: "B06 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `b06-device-${guest.slug}`;
  await registerDevice(guest.slug, key, { label: "Móvil B06" });
  return { guest, entity: entity as Entity, key, ip: `10.7.${n++}.9` };
}

async function callOpenRaw(s: Setup): Promise<{ status: number; text: string; body: any }> {
  const { POST } = await import("@/web/pages/api/giltza/open");
  const req = new Request("http://localhost/api/giltza/open", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: s.guest.slug, deviceKey: s.key, entity_id: s.entity.entity_id }),
  });
  const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
  const text = await res.text();
  return { status: res.status, text, body: JSON.parse(text) };
}

async function latestLogFor(s: Setup) {
  const logs = await getRecentLogs(100);
  return logs.find((l) => l.guestSlug === s.guest.slug && l.entityId === s.entity.entity_id);
}

const scenarios: Array<{
  name: string;
  respond: () => Response;
  expectedCode: string;
}> = [
  {
    name: "401 invalid token -> ha_unauthorized in log, generic to guest",
    respond: () => new Response(SECRET_MARKER, { status: 401 }),
    expectedCode: "ha_unauthorized",
  },
  {
    name: "403 -> ha_forbidden in log, generic to guest",
    respond: () => new Response(SECRET_MARKER, { status: 403 }),
    expectedCode: "ha_forbidden",
  },
  {
    name: "404 missing entity/service -> ha_not_found in log, generic to guest",
    respond: () => new Response(SECRET_MARKER, { status: 404 }),
    expectedCode: "ha_not_found",
  },
  {
    name: "400 invalid service -> ha_bad_request in log, generic to guest",
    respond: () => new Response(SECRET_MARKER, { status: 400 }),
    expectedCode: "ha_bad_request",
  },
  {
    name: "network throw -> ha_unreachable in log, generic to guest",
    respond: () => {
      throw new Error("connect ECONNREFUSED ha-stub.invalid");
    },
    expectedCode: "ha_unreachable",
  },
  {
    name: "timeout throw -> ha_timeout in log, generic to guest",
    respond: () => {
      throw new Error("The operation timed out.");
    },
    expectedCode: "ha_timeout",
  },
];

describe("POST /api/giltza/open fine HA codes + generic guest error (B06)", () => {
  for (const sc of scenarios) {
    test(sc.name, async () => {
      const s = await makeSetup();
      responder = sc.respond;
      try {
        const { status, text, body } = await callOpenRaw(s);
        expect(status).toBe(500);
        // Guest sees only the generic shape: no excerpt, no status, no code leak.
        expect(body.success).toBe(false);
        expect(body.error).toBe("Home Assistant could not complete the action");
        expect(body.code).toBe("ha_error");
        expect(text).not.toContain(SECRET_MARKER);
        expect(text).not.toContain("HTTP 4");
        expect(text).not.toContain("ECONNREFUSED");

        const row = await latestLogFor(s);
        expect(row).toBeDefined();
        expect(row!.success).toBe(0);
        expect(row!.errorCode).toBe(sc.expectedCode);
        expect(row!.deviceLabel).toBe("Móvil B06");
      } finally {
        await deleteGuest(s.guest.slug);
        await deleteEntity(s.entity.id);
      }
    });
  }

  test("the three T6 cases produce three distinct persisted codes", async () => {
    const codes = new Set<string>();
    for (const status of [401, 404, 400]) {
      const s = await makeSetup();
      responder = () => new Response(SECRET_MARKER, { status });
      try {
        await callOpenRaw(s);
        const row = await latestLogFor(s);
        expect(row).toBeDefined();
        codes.add(row!.errorCode as string);
      } finally {
        await deleteGuest(s.guest.slug);
        await deleteEntity(s.entity.id);
      }
    }
    expect(codes.size).toBe(3);
    expect([...codes].sort()).toEqual(["ha_bad_request", "ha_not_found", "ha_unauthorized"]);
  });
});
