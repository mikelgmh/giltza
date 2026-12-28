import { describe, expect, test, beforeAll, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  getGuestEntities,
  normalizeIdempotencyKey,
  openPayloadFingerprint,
  getOpenIdempotencyRecord,
  putOpenIdempotencyRecord,
  deleteOpenIdempotencyRecord,
  OPEN_IDEMPOTENCY_KEY_MAX_LENGTH,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";
import { eq } from "drizzle-orm";

// T18 acceptance against SIMULATED HA only (stubbed global fetch, like
// open-concurrency.test.ts): a keyed open actuates exactly once; sequential
// and concurrent retries with the same key + payload replay the stored
// result; the same key with a different payload is a 409 conflict.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;
let ipSeq = 0;
const freshIp = () => `10.14.${ipSeq++}.7`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let stubEntityId = "";
let stubState = "locked";

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  resetNotifyDedupeForTests();
  globalThis.fetch = (async (input: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/")) {
      return new Response("{}", { status: 200 }); // B08 notify: not an actuation
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      // Slow simulated HA so concurrent twins actually overlap.
      await new Promise((r) => setTimeout(r, 150));
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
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

/** Guest with two granted lock entities (unlimited) + a registered device. */
async function makeGuest() {
  const entityA = await createEntity("Front door T18", uniq("lock.t18a"), "lock", "unlock");
  const entityB = await createEntity("Back door T18", uniq("lock.t18b"), "lock", "unlock");
  const guest = await createGuest({
    name: "T18 Guest",
    relation: "Visita",
    expiryPreset: "permanent",
    expiresAt: null,
    expiresLabel: "Permanente",
    schedule: null,
    active: 1,
  });
  await grantGuestEntity(guest.slug, entityA.id, null);
  await grantGuestEntity(guest.slug, entityB.id, null);
  const key = `t18-device-${guest.slug}`;
  await registerDevice(guest.slug, key, { label: "Móvil T18" });
  return { entityA, entityB, guest, deviceKey: key };
}

async function destroy(ctx: Awaited<ReturnType<typeof makeGuest>>) {
  await deleteGuest(ctx.guest.slug);
  await deleteEntity(ctx.entityA.id);
  await deleteEntity(ctx.entityB.id);
}

describe("POST /api/giltza/open Idempotency-Key (T18)", () => {
  test("sequential replay: same key + payload returns the stored result, one actuation, one use", async () => {
    const ctx = await makeGuest();
    stubEntityId = ctx.entityA.entity_id;
    stubState = "locked";
    serviceCalls = 0;
    const idemKey = `idem-seq-${ctx.guest.slug}`;

    const { POST } = await import("@/web/pages/api/giltza/open");
    const call = () =>
      POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
          body: JSON.stringify({ slug: ctx.guest.slug, deviceKey: ctx.deviceKey, entity_id: ctx.entityA.entity_id }),
        }),
        clientAddress: freshIp(),
      } as any) as Promise<Response>;

    try {
      const first = await call();
      expect(first.status).toBe(200);
      expect(first.headers.get("idempotent-replay")).toBeNull();
      const firstBody = (await first.json()) as any;
      expect(firstBody.success).toBe(true);
      expect(firstBody.verified).toBe(true);
      expect(serviceCalls).toBe(1);

      const replay = await call();
      expect(replay.status).toBe(200);
      expect(replay.headers.get("idempotent-replay")).toBe("true");
      const replayBody = (await replay.json()) as any;
      expect(replayBody).toEqual(firstBody);
      // No re-actuation, no second counted use.
      expect(serviceCalls).toBe(1);
      const grants = await getGuestEntities(ctx.guest.slug);
      expect(grants.find((g) => g.id === ctx.entityA.id)?.uses).toBe(1);
    } finally {
      await destroy(ctx);
    }
  }, 15_000);

  test("concurrent duplicates with the same key collapse to one actuation", async () => {
    const ctx = await makeGuest();
    stubEntityId = ctx.entityA.entity_id;
    stubState = "locked";
    serviceCalls = 0;
    const idemKey = `idem-conc-${ctx.guest.slug}`;

    const { POST } = await import("@/web/pages/api/giltza/open");
    const call = () =>
      POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
          body: JSON.stringify({ slug: ctx.guest.slug, deviceKey: ctx.deviceKey, entity_id: ctx.entityA.entity_id }),
        }),
        clientAddress: freshIp(),
      } as any) as Promise<Response>;

    try {
      const [r1, r2] = await Promise.all([call(), call()]);
      expect(r1.status).toBe(200);
      expect(r2.status).toBe(200);
      expect(serviceCalls).toBe(1);
      const grants = await getGuestEntities(ctx.guest.slug);
      expect(grants.find((g) => g.id === ctx.entityA.id)?.uses).toBe(1);
    } finally {
      await destroy(ctx);
    }
  }, 15_000);

  test("same key with a different payload is a 409 conflict and never actuates", async () => {
    const ctx = await makeGuest();
    stubEntityId = ctx.entityA.entity_id;
    stubState = "locked";
    serviceCalls = 0;
    const idemKey = `idem-conflict-${ctx.guest.slug}`;

    const { POST } = await import("@/web/pages/api/giltza/open");
    const call = (entityId: string) =>
      POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
          body: JSON.stringify({ slug: ctx.guest.slug, deviceKey: ctx.deviceKey, entity_id: entityId }),
        }),
        clientAddress: freshIp(),
      } as any) as Promise<Response>;

    try {
      const first = await call(ctx.entityA.entity_id);
      expect(first.status).toBe(200);
      expect(serviceCalls).toBe(1);

      // Same key, OTHER granted entity: fingerprint differs → conflict,
      // decided from the stored fingerprint before any actuation.
      const conflict = await call(ctx.entityB.entity_id);
      expect(conflict.status).toBe(409);
      const conflictBody = (await conflict.json()) as any;
      expect(conflictBody.code).toBe("idempotency_conflict");
      expect(serviceCalls).toBe(1);
    } finally {
      await destroy(ctx);
    }
  }, 15_000);

  test("an expired record is treated as absent: the key executes again", async () => {
    const ctx = await makeGuest();
    stubEntityId = ctx.entityA.entity_id;
    stubState = "locked";
    serviceCalls = 0;
    const idemKey = `idem-exp-${ctx.guest.slug}`;

    const { POST } = await import("@/web/pages/api/giltza/open");
    const call = () =>
      POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: { "content-type": "application/json", "Idempotency-Key": idemKey },
          body: JSON.stringify({ slug: ctx.guest.slug, deviceKey: ctx.deviceKey, entity_id: ctx.entityA.entity_id }),
        }),
        clientAddress: freshIp(),
      } as any) as Promise<Response>;

    try {
      const first = await call();
      expect(first.status).toBe(200);
      expect(serviceCalls).toBe(1);

      // Force-expire the stored record (epoch ms in the past).
      const { getDb, openIdempotencyTable } = await import("@/db/connection");
      const db = await getDb();
      await db
        .update(openIdempotencyTable)
        .set({ expiresAt: 1 })
        .where(eq(openIdempotencyTable.idempotencyKey, idemKey));

      stubState = "locked"; // so the second execution verifies again
      const second = await call();
      expect(second.status).toBe(200);
      expect(second.headers.get("idempotent-replay")).toBeNull();
      expect(serviceCalls).toBe(2);
    } finally {
      await destroy(ctx);
    }
  }, 15_000);

  test("an over-long Idempotency-Key is rejected as invalid_body without actuating", async () => {
    const ctx = await makeGuest();
    stubEntityId = ctx.entityA.entity_id;
    stubState = "locked";
    serviceCalls = 0;

    const { POST } = await import("@/web/pages/api/giltza/open");
    try {
      const res = (await POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: {
            "content-type": "application/json",
            "Idempotency-Key": "k".repeat(OPEN_IDEMPOTENCY_KEY_MAX_LENGTH + 1),
          },
          body: JSON.stringify({ slug: ctx.guest.slug, deviceKey: ctx.deviceKey, entity_id: ctx.entityA.entity_id }),
        }),
        clientAddress: freshIp(),
      } as any)) as Response;
      expect(res.status).toBe(400);
      expect(((await res.json()) as any).code).toBe("invalid_body");
      expect(serviceCalls).toBe(0);
    } finally {
      await destroy(ctx);
    }
  }, 15_000);
});

describe("idempotency store helpers (db layer)", () => {
  test("key normalization trims and bounds length", () => {
    expect(normalizeIdempotencyKey("  abc-123  ")).toBe("abc-123");
    expect(normalizeIdempotencyKey("")).toBeNull();
    expect(normalizeIdempotencyKey("   ")).toBeNull();
    expect(normalizeIdempotencyKey("k".repeat(OPEN_IDEMPOTENCY_KEY_MAX_LENGTH))).not.toBeNull();
    expect(normalizeIdempotencyKey("k".repeat(OPEN_IDEMPOTENCY_KEY_MAX_LENGTH + 1))).toBeNull();
    expect(normalizeIdempotencyKey(undefined)).toBeNull();
    expect(normalizeIdempotencyKey(42)).toBeNull();
  });

  test("fingerprint is stable and sensitive to payload changes", () => {
    const base = {
      slug: "guest-1",
      entityId: "lock.front_door",
      deviceKeyHash: "hash-a",
      lat: 43.1,
      lng: -2.9,
      accuracy: 12,
      webauthnId: null,
    };
    const fp = openPayloadFingerprint(base);
    expect(fp).toBe(openPayloadFingerprint({ ...base }));
    expect(fp).not.toBe(openPayloadFingerprint({ ...base, entityId: "lock.back_door" }));
    expect(fp).not.toBe(openPayloadFingerprint({ ...base, deviceKeyHash: "hash-b" }));
    expect(fp).not.toBe(openPayloadFingerprint({ ...base, lat: 43.2 }));
    expect(fp).not.toBe(openPayloadFingerprint({ ...base, webauthnId: "cred-1" }));
    expect(fp).toMatch(/^[0-9a-f]{64}$/);
  });

  test("put/get/delete round-trip honours the expiry timestamp", async () => {
    const key = uniq("idem-db");
    try {
      const stored = await putOpenIdempotencyRecord({
        key,
        fingerprint: "fp-1",
        guestSlug: "guest-x",
        entityId: "lock.front_door",
        status: 200,
        body: JSON.stringify({ success: true }),
      });
      expect(stored.key).toBe(key);
      expect(stored.expiresAtMs).toBeGreaterThan(Date.now());

      const fetched = await getOpenIdempotencyRecord(key);
      expect(fetched).toMatchObject({ key, fingerprint: "fp-1", status: 200, guestSlug: "guest-x" });

      // Already-expired rows read as absent (and are lazily deleted).
      await putOpenIdempotencyRecord({
        key: `${key}-old`,
        fingerprint: "fp-1",
        guestSlug: "guest-x",
        entityId: "lock.front_door",
        status: 200,
        body: "{}",
        expiresAtMs: Date.now() - 1,
      });
      expect(await getOpenIdempotencyRecord(`${key}-old`)).toBeNull();

      await deleteOpenIdempotencyRecord(key);
      expect(await getOpenIdempotencyRecord(key)).toBeNull();
    } finally {
      await deleteOpenIdempotencyRecord(key).catch(() => {});
      await deleteOpenIdempotencyRecord(`${key}-old`).catch(() => {});
    }
  });
});
