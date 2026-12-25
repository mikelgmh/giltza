import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  getEntity,
  getAllEntities,
  setConfig,
  validateEntityPayload,
  PAYLOAD_MAX_BYTES,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";
import { DOMAIN_SERVICE_MAP } from "@/shared/ha-client";

// B10 acceptance with SIMULATED HA only (stubbed fetch):
//  - script/valve/input_button are discoverable (map), linkable and open with
//    exactly 1 simulated actuation each; B05 treatment confirmed (script and
//    input_button degrade unverified without polling, valve verifies).
//  - payload is validated AT SAVE (invalid -> 400, nothing persisted) and
//    merged into the service body at open UNDER entity_id (payload can
//    never redirect the actuation); without payload the body is identical to
//    the historical {"entity_id": ...}.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };
let cookies: { get: (name: string) => { value: string } | undefined };

let serviceCalls: Array<{ url: string; body: any }> = [];
let statesCalls = 0;
let stubEntityId = "";
let stubState = "off";
let onService: ((url: string) => Response) | null = null;

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  resetNotifyDedupeForTests();
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  cookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/")) return new Response("{}", { status: 200 });
    if (url.includes("/api/services/")) {
      serviceCalls.push({ url, body: init?.body ? JSON.parse(String(init.body)) : null });
      return onService ? onService(url) : new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      statesCalls++;
      return new Response(JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]), {
        status: 200,
      });
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

afterAll(async () => {
  globalThis.fetch = realFetch;
  resetNotifyDedupeForTests();
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
  try {
    await setConfig("ha_url", "");
    await setConfig("ha_token", "");
  } catch {}
});

describe("validateEntityPayload (save-time rules)", () => {
  test("absent/null -> null ok; object and JSON-string objects normalize", () => {
    expect(validateEntityPayload(undefined)).toEqual({ ok: true, value: null });
    expect(validateEntityPayload(null)).toEqual({ ok: true, value: null });
    expect(validateEntityPayload({ a: 1 })).toEqual({ ok: true, value: '{"a":1}' });
    expect(validateEntityPayload('{"b":[1,2]}')).toEqual({ ok: true, value: '{"b":[1,2]}' });
    expect(validateEntityPayload({})).toEqual({ ok: true, value: "{}" });
  });

  test("non-objects, arrays and garbage strings are invalid", () => {
    for (const bad of [[1, 2], 42, true, "not json", "[1,2]", '"str"', "null"]) {
      expect(validateEntityPayload(bad).ok).toBe(false);
    }
  });

  test(`serialized size over ${PAYLOAD_MAX_BYTES} bytes is invalid, under is ok`, () => {
    const big = { data: "x".repeat(PAYLOAD_MAX_BYTES) };
    expect(validateEntityPayload(big).ok).toBe(false);
    expect(validateEntityPayload({ data: "x".repeat(64) }).ok).toBe(true);
  });
});

describe("device endpoints persist payload (B10)", () => {
  test("POST devices with payload object -> 201 with stored payload; invalid -> 400 and nothing persisted", async () => {
    const { POST } = await import("@/web/pages/api/giltza/devices");
    const eid = uniq("script.payload");
    const okRes = (await POST({
      request: new Request("http://localhost/api/giltza/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Script", entity_id: eid, domain: "script", service: "turn_on", payload: { mode: "fast" } }),
      }),
      cookies,
      clientAddress: "127.0.0.1",
    } as any)) as Response;
    expect(okRes.status).toBe(201);
    const created = (await okRes.json()) as any;
    expect(created.payload).toBe('{"mode":"fast"}');
    await deleteEntity(created.id);

    const badId = uniq("script.bad");
    const badRes = (await POST({
      request: new Request("http://localhost/api/giltza/devices", {
        method: "POST",
        headers: { "content-type": "application/json" },
        body: JSON.stringify({ name: "Bad", entity_id: badId, domain: "script", service: "turn_on", payload: [1, 2] }),
      }),
      cookies,
      clientAddress: "127.0.0.1",
    } as any)) as Response;
    expect(badRes.status).toBe(400);
    expect(((await badRes.json()) as any).code).toBe("invalid_body");
    expect((await getAllEntities()).map((e) => e.entity_id)).not.toContain(badId);
  });

  test("PUT devices/[id]: sets payload, null clears, invalid rejects and keeps previous", async () => {
    const ent = await createEntity("Valve", uniq("valve.put"), "valve", "open");
    const { PUT } = await import("@/web/pages/api/giltza/devices/[id]");
    const put = async (payload: unknown) =>
      (await PUT({
        request: new Request("http://localhost/api/giltza/devices/x", {
          method: "PUT",
          headers: { "content-type": "application/json" },
          body: JSON.stringify({ name: "Valve", payload }),
        }),
        cookies,
        params: { id: String(ent.id) },
        clientAddress: "127.0.0.1",
      } as any)) as Response;
    try {
      expect((await put({ position: 50 })).status).toBe(200);
      expect((await getEntity(ent.id))!.payload).toBe('{"position":50}');

      const bad = await put("garbage{");
      expect(bad.status).toBe(400);
      expect((await getEntity(ent.id))!.payload).toBe('{"position":50}'); // intact

      expect((await put(null)).status).toBe(200);
      expect((await getEntity(ent.id))!.payload).toBeNull();
    } finally {
      await deleteEntity(ent.id);
    }
  });
});

async function openScenario(domain: string, payload: string | null, prior: string, flipTo: string | null) {
  const service = DOMAIN_SERVICE_MAP[domain];
  const entity = await createEntity(`E ${domain}`, uniq(`${domain}.open`), domain, service, payload);
  const guest = await createGuest({
    name: "B10 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `b10-device-${guest.slug}-${domain}`;
  await registerDevice(guest.slug, key, { label: "Móvil B10" });
  stubEntityId = entity.entity_id;
  stubState = prior;
  serviceCalls = [];
  statesCalls = 0;
  onService = () => {
    if (flipTo !== null) stubState = flipTo;
    return new Response("{}", { status: 200 });
  };
  try {
    const { POST } = await import("@/web/pages/api/giltza/open");
    const req = new Request("http://localhost/api/giltza/open", {
      method: "POST",
      headers: { "content-type": "application/json" },
      body: JSON.stringify({ slug: guest.slug, deviceKey: key, entity_id: entity.entity_id }),
    });
    const res = (await POST({ request: req, clientAddress: `10.17.${n++}.31` } as any)) as Response;
    return { status: res.status, body: (await res.json()) as any, entity };
  } finally {
    onService = null;
    await deleteGuest(guest.slug);
    await deleteEntity(entity.id);
  }
}

describe("open with the 3 new domains + payload merge (B10, simulated HA)", () => {
  test("script turn_on without payload: body is exactly {entity_id}, 1 call, unverified without polling", async () => {
    const { status, body, entity } = await openScenario("script", null, "off", null);
    expect(status).toBe(200);
    expect(body.verified).toBe(false);
    expect(serviceCalls).toHaveLength(1);
    expect(serviceCalls[0].url).toBe(`${STUB_BASE}/api/services/script/turn_on`);
    expect(serviceCalls[0].body).toEqual({ entity_id: entity.entity_id });
    expect(statesCalls).toBe(0); // momentary: no prior capture, no poll (B05)
  });

  test("valve open with payload: merged body, 1 call, verified on closed->open", async () => {
    const { status, body, entity } = await openScenario("valve", '{"force":true}', "closed", "open");
    expect(status).toBe(200);
    expect(body.verified).toBe(true);
    expect(serviceCalls).toHaveLength(1);
    expect(serviceCalls[0].url).toBe(`${STUB_BASE}/api/services/valve/open`);
    expect(serviceCalls[0].body).toEqual({ force: true, entity_id: entity.entity_id });
  });

  test("input_button press with payload: merged body, 1 call, unverified", async () => {
    const { status, body, entity } = await openScenario("input_button", '{"source":"test"}', "unknown", null);
    expect(status).toBe(200);
    expect(body.verified).toBe(false);
    expect(serviceCalls).toHaveLength(1);
    expect(serviceCalls[0].body).toEqual({ source: "test", entity_id: entity.entity_id });
  });

  test("payload cannot redirect actuation: entity_id from the grant always wins", async () => {
    const { status, entity } = await openScenario("valve", '{"entity_id":"lock.evil","x":1}', "closed", "open");
    expect(status).toBe(200);
    expect(serviceCalls).toHaveLength(1);
    expect(serviceCalls[0].body.entity_id).toBe(entity.entity_id);
    expect(serviceCalls[0].body.x).toBe(1);
  });
});
