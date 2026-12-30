import { describe, expect, test, beforeAll, beforeEach, afterAll } from "bun:test";
import {
  createGuest,
  grantGuestEntity,
  registerDevice,
  deleteGuest,
  createEntity,
  deleteEntity,
  setConfig,
  getGuestEntities,
  getOpenRequestById,
  createOpenRequest,
  hashPollToken,
  generatePollToken,
  type Guest,
  type Entity,
} from "@/db";
import { resetNotifyDedupeForTests } from "@/shared/admin-notify";

// Regression: the guest approval polling race. decideOpenRequest claims the
// approval (status "approved") BEFORE actuateGuestOpen runs against HA and
// BEFORE storeOpenRequestResult persists the outcome, so a guest poll that
// lands in that window observes approved-without-result. That shape is an
// IN-PROGRESS execution ("executing" on the guest polling wire), never a
// terminal failure: only a stored result may end guest polling as
// success/failure (the client additionally bounds the wait by expiresAt).
// HA is simulated with a stubbed global fetch whose service call can be
// held by a deferred promise; no real HA instance is touched.

let n = 0;
const uniq = (p: string) => `${p}-${Date.now()}-${n++}`;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

let serviceCalls = 0;
let stubEntityId = "";
let stubState = "locked";
/** When set, the HA service call blocks until this deferred resolves. */
let serviceGate: Promise<void> | null = null;
let releaseServiceGate: (() => void) | null = null;

type Cookies = { get: (name: string) => { value: string } | undefined };
let adminCookies: Cookies;

function holdServiceCalls(): void {
  serviceGate = new Promise<void>((resolve) => {
    releaseServiceGate = resolve;
  });
}

function releaseHeldServiceCalls(): void {
  releaseServiceGate?.();
  serviceGate = null;
  releaseServiceGate = null;
}

const sleep = (ms: number) => new Promise<void>((resolve) => setTimeout(resolve, ms));

async function waitForServiceCall(): Promise<void> {
  for (let i = 0; i < 200 && serviceCalls === 0; i++) await sleep(10);
  expect(serviceCalls).toBe(1);
}

beforeAll(async () => {
  process.env.HA_URL = STUB_BASE;
  process.env.HA_TOKEN = "stub-token-not-real";
  await setConfig("ha_url", STUB_BASE);
  await setConfig("ha_token", "stub-token-not-real");
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  adminCookies = { get: (name: string) => (name === "session" ? { value: token } : undefined) };
  globalThis.fetch = (async (input: any, init?: any) => {
    const url = String(input?.url ?? input ?? "");
    if (url.includes("/api/services/notify/")) {
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/services/")) {
      serviceCalls++;
      if (serviceGate) await serviceGate;
      stubState = "unlocked";
      return new Response("{}", { status: 200 });
    }
    if (url.includes("/api/states")) {
      return new Response(JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]), { status: 200 });
    }
    return new Response("stub: unexpected call", { status: 404 });
  }) as typeof fetch;
});

beforeEach(() => {
  resetNotifyDedupeForTests();
  serviceCalls = 0;
  stubState = "locked";
  serviceGate = null;
  releaseServiceGate = null;
});

afterAll(async () => {
  releaseHeldServiceCalls();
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
  const entity = await createEntity("Puerta RACE", uniq("lock.race"), "lock", "unlock");
  const guest = await createGuest({
    name: "RACE Guest",
    expiryPreset: "permanent",
    active: 1,
    requireApproval: true,
    approvalNotifyService: null,
  });
  await grantGuestEntity(guest.slug, entity.id);
  const key = `race-device-${guest.slug}`;
  await registerDevice(guest.slug, key, { label: "Móvil RACE" });
  stubEntityId = entity.entity_id;
  return { guest, entity: entity as Entity, key, ip: `10.31.${n++}.7` };
}

async function cleanup(s: Setup) {
  await deleteGuest(s.guest.slug);
  await deleteEntity(s.entity.id);
}

async function callCreate(s: Setup) {
  const { POST } = await import("@/web/pages/api/giltza/open-requests");
  const req = new Request("http://localhost/api/giltza/open-requests", {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({ slug: s.guest.slug, deviceKey: s.key, entity_id: s.entity.entity_id }),
  });
  const res = (await POST({ request: req, clientAddress: s.ip } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

async function callStatus(id: number, token: string, ip: string) {
  const { GET } = await import("@/web/pages/api/giltza/open-requests/[id]");
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}`, {
    headers: { authorization: `Bearer ${token}` },
  });
  const res = (await GET({ request: req, params: { id: String(id) }, clientAddress: ip } as any)) as Response;
  return { status: res.status, body: (await res.json()) as any };
}

async function callApprove(s: Setup, id: number) {
  const { POST } = await import("@/web/pages/api/giltza/open-requests/[id]/approve");
  const req = new Request(`http://localhost/api/giltza/open-requests/${id}/approve`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: "{}",
  });
  const res = (await POST({
    request: req,
    cookies: adminCookies,
    params: { id: String(id) },
    clientAddress: s.ip,
  } as any)) as Response;
  return { status: res.status, body: (await res.json().catch(() => ({}))) as any };
}

describe("guest poll during approval execution (poll race)", () => {
  test("poll while HA actuation is held keeps waiting (executing, result null); after release the stored result opens exactly once", async () => {
    const s = await makeSetup();
    try {
      const created = await callCreate(s);
      expect(created.status).toBe(202);
      expect(created.body.status).toBe("pending");
      expect(serviceCalls).toBe(0);

      holdServiceCalls();
      // Admin approves but execution is NOT awaited: the claim lands and
      // actuateGuestOpen blocks inside the held HA service call.
      const approvePromise = callApprove(s, created.body.id);
      await waitForServiceCall();

      // The claim is already visible in the DB (approved, no result yet)…
      const claimed = await getOpenRequestById(created.body.id);
      expect(claimed?.status).toBe("approved");
      expect(claimed?.openErrorCode).toBeNull();
      expect(claimed?.openVerification).toBeNull();

      // …but the guest poll must read it as in-progress execution, NOT as a
      // terminal state: status "executing" with result still null.
      const during = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(during.status).toBe(200);
      expect(during.body.status).toBe("executing");
      expect(during.body.result).toBeNull();
      // Still exactly one (held) actuation attempt; no failure stored.
      expect(serviceCalls).toBe(1);

      releaseHeldServiceCalls();
      const approved = await approvePromise;
      expect(approved.status).toBe(200);
      expect(approved.body.status).toBe("approved");
      expect(approved.body.result.success).toBe(true);
      expect(approved.body.result.verified).toBe(true);
      expect(serviceCalls).toBe(1);

      // The next guest poll is terminal SUCCESS with the stored result.
      const after = await callStatus(created.body.id, created.body.pollingToken, s.ip);
      expect(after.status).toBe(200);
      expect(after.body.status).toBe("approved");
      expect(after.body.result).toEqual({
        success: true,
        verified: true,
        verification: "verified",
        code: "ok_verified",
      });
      const grants = await getGuestEntities(s.guest.slug);
      expect(grants.find((g) => g.entityId === s.entity.entity_id)?.uses).toBe(1);
    } finally {
      releaseHeldServiceCalls();
      await cleanup(s);
    }
  });

  test("executing persists past expiresAt while execution is held (server never terminal-fails it); a later stored result still wins", async () => {
    const s = await makeSetup();
    try {
      // Request expiring in ~1.5 s (client-side bound: the guest stops
      // waiting once a poll observes executing+null at/after expiresAt).
      const poll = generatePollToken();
      const req = await createOpenRequest({
        guestSlug: s.guest.slug,
        entityId: s.entity.entity_id,
        pollTokenHash: hashPollToken(poll),
        deviceLabel: "Móvil RACE",
        ip: s.ip,
        userAgent: null,
        now: new Date(Date.now() - (5 * 60_000 - 1_500)),
      });
      const token = `${poll}`;

      holdServiceCalls();
      const approvePromise = callApprove(s, req.id);
      await waitForServiceCall();
      // Let expiresAt pass while actuation is still held.
      await sleep(1_800);

      const during = await callStatus(req.id, token, s.ip);
      expect(during.status).toBe(200);
      expect(during.body.status).toBe("executing");
      expect(during.body.result).toBeNull();
      expect(serviceCalls).toBe(1);

      releaseHeldServiceCalls();
      const approved = await approvePromise;
      expect(approved.status).toBe(200);
      expect(approved.body.result.success).toBe(true);
      expect(serviceCalls).toBe(1);

      // A stored result ends polling as success even though it landed
      // after expiresAt: the first poll that observes it wins.
      const after = await callStatus(req.id, token, s.ip);
      expect(after.body.status).toBe("approved");
      expect(after.body.result.success).toBe(true);
      expect(after.body.result.verified).toBe(true);
    } finally {
      releaseHeldServiceCalls();
      await cleanup(s);
    }
  });
});
