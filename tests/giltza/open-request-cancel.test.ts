import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
// No load-time unlink (see devices-api.test.ts): cleanup runs in beforeAll
// after closeDb() so a still-open inherited WAL handle is never orphaned.
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const STUB_BASE = "http://ha-stub.invalid";
const realFetch = globalThis.fetch;
let serviceCalls = 0;
let stubEntityId = "";
let stubState = "locked";

afterAll(async () => {
  globalThis.fetch = realFetch;
  try {
    const db = await import("@/db");
    await db.setConfig("ha_url", "");
    await db.setConfig("ha_token", "");
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      if (existsSync(f)) unlinkSync(f);
    }
  } catch {}
});

type Cookies = { get: (name: string) => { value: string } | undefined };

async function adminCookies(): Promise<Cookies> {
  const { createAdminSession } = await import("@/shared/auth");
  const token = await createAdminSession();
  return { get: (name: string) => (name === "session" ? { value: token } : undefined) };
}

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe("guest cancel own open-request with polling token (Phase 4B)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let approveToken: string;

  async function poll(id: number, token?: string, method: "GET" | "DELETE" = "GET") {
    const mod = await import("@/web/pages/api/giltza/open-requests/[id]");
    const handler = method === "GET" ? mod.GET : mod.DELETE;
    return jsonOf((await handler({
      request: new Request(`http://localhost/api/giltza/open-requests/${id}`, {
        method,
        headers: token ? { Authorization: `Bearer ${token}` } : {},
      }),
      params: { id: String(id) },
      clientAddress: "203.0.113.7",
    } as any)) as Response);
  }

  async function seedPending(now?: Date) {
    const door = await db.createEntity(`Cancel Door ${uniq()}`, `lock.cancel_${uniq()}`, "lock", "unlock");
    const guest = await db.createGuest({ name: "Cancel Guest", expiryPreset: "permanent", active: 1, requireApproval: true });
    await db.grantGuestEntity(guest.slug, door.id);
    stubEntityId = door.entity_id;
    stubState = "locked";
    const pollingToken = db.generatePollToken();
    const req = await db.createOpenRequest({
      guestSlug: guest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken(pollingToken),
      ip: "203.0.113.7",
      now,
    });
    return { guest, door, req, pollingToken };
  }

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    approveToken = (await db.createApiToken("Cancel approve", "approve")).token;

    await db.setConfig("ha_url", STUB_BASE);
    await db.setConfig("ha_token", "stub-token-not-real");
    globalThis.fetch = (async (input: any) => {
      const url = String(input?.url ?? input ?? "");
      if (url.includes("/api/services/notify/")) return new Response("{}", { status: 200 });
      if (url.includes("/api/services/")) {
        serviceCalls++;
        if (stubState === "locked") stubState = "unlocked";
        return new Response("{}", { status: 200 });
      }
      if (url.includes("/api/states")) {
        return new Response(JSON.stringify([{ entity_id: stubEntityId, state: stubState, attributes: {} }]), { status: 200 });
      }
      return new Response("stub: unexpected call", { status: 404 });
    }) as typeof fetch;
  });

  it("happy path: cancel transitions to cancelled, polling reflects it, one guest_polling audit row", async () => {
    const { req, pollingToken } = await seedPending();
    serviceCalls = 0;

    const res = await poll(req.id, pollingToken, "DELETE");
    expect(res.status).toBe(200);
    expect(res.body).toMatchObject({ id: req.id, status: "cancelled", result: null });
    expect(res.body.decidedAt).toBeString();
    expect((await db.getOpenRequestById(req.id))!.status).toBe("cancelled");
    expect(serviceCalls).toBe(0);

    const polled = await poll(req.id, pollingToken, "GET");
    expect(polled.status).toBe(200);
    expect(polled.body.status).toBe("cancelled");

    const entries = await db.listAdminAudit({ entityRef: String(req.id), action: "open_request.cancel" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("guest_polling");
    expect(entries[0]!.actorId).toBe(`request:${req.id}`);
    expect(entries[0]!.details).toMatchObject({ requestId: req.id, status: "cancelled" });
    expect(JSON.stringify(entries[0])).not.toContain(pollingToken);
    expect(JSON.stringify(entries[0])).not.toContain("pollTokenHash");

    // Double cancel: idempotent 200 replay, still exactly one audit row.
    const again = await poll(req.id, pollingToken, "DELETE");
    expect(again.status).toBe(200);
    expect(again.body.status).toBe("cancelled");
    expect(await db.listAdminAudit({ entityRef: String(req.id), action: "open_request.cancel" }, 10, 0)).toHaveLength(1);
  });

  it("wrong/missing polling token is rejected (401) with no state change or audit row", async () => {
    const { req } = await seedPending();
    for (const token of [undefined, "wrong-token-xyz"] as const) {
      const res = await poll(req.id, token, "DELETE");
      expect(res.status, String(token)).toBe(401);
      expect(res.body.code, String(token)).toBe("request_token_invalid");
    }
    expect((await db.getOpenRequestById(req.id))!.status).toBe("pending");
    expect(await db.listAdminAudit({ entityRef: String(req.id) }, 10, 0)).toHaveLength(0);
  });

  it("approve/deny after cancel -> 409 already decided, zero HA calls (approval tokens die)", async () => {
    const { req, pollingToken } = await seedPending();
    await poll(req.id, pollingToken, "DELETE");
    serviceCalls = 0;

    // Console approve route.
    const { POST: consoleApprove } = await import("@/web/pages/api/giltza/open-requests/[id]/approve");
    const consoleRes = await jsonOf((await consoleApprove({
      request: new Request(`http://localhost/api/giltza/open-requests/${req.id}/approve`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
      cookies,
      params: { id: String(req.id) },
    } as any)) as Response);
    expect(consoleRes.status).toBe(409);
    expect(consoleRes.body.code).toBe("request_not_pending");

    // v1 approve-scope route.
    const { POST: v1Approve } = await import("@/web/pages/api/v1/open-requests/[id]/approve");
    const v1Res = await jsonOf((await v1Approve({
      request: new Request(`http://x/api/v1/open-requests/${req.id}/approve`, {
        method: "POST",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      }),
      params: { id: String(req.id) },
    } as any)) as Response);
    expect(v1Res.status).toBe(409);
    expect(v1Res.body.code).toBe("request_not_pending");

    // Console deny route also conflicts (no resurrection either way).
    const { POST: consoleDeny } = await import("@/web/pages/api/giltza/open-requests/[id]/deny");
    const denyRes = await jsonOf((await consoleDeny({
      request: new Request(`http://localhost/api/giltza/open-requests/${req.id}/deny`, { method: "POST", headers: { "Content-Type": "application/json" }, body: "{}" }),
      cookies,
      params: { id: String(req.id) },
    } as any)) as Response);
    expect(denyRes.status).toBe(409);

    expect(serviceCalls).toBe(0);
    expect((await db.getOpenRequestById(req.id))!.status).toBe("cancelled");
    // Only the cancel audit row exists (no approve/deny rows for rejections).
    expect(await db.listAdminAudit({ entityRef: String(req.id) }, 10, 0)).toHaveLength(1);
  });

  it("cancel after approve/deny/expire: 409 conflicts, no state change; lazy expiry on stale pending", async () => {
    // After approve.
    const a = await seedPending();
    await db.claimOpenRequestApproval(a.req.id, "console");
    const afterApprove = await poll(a.req.id, a.pollingToken, "DELETE");
    expect(afterApprove.status).toBe(409);
    expect(afterApprove.body.code).toBe("request_not_pending");
    expect((await db.getOpenRequestById(a.req.id))!.status).toBe("approved");

    // After deny.
    const d = await seedPending();
    await db.denyOpenRequest(d.req.id, "console");
    const afterDeny = await poll(d.req.id, d.pollingToken, "DELETE");
    expect(afterDeny.status).toBe(409);
    expect(afterDeny.body.code).toBe("request_not_pending");
    expect((await db.getOpenRequestById(d.req.id))!.status).toBe("denied");

    // Already expired status.
    const e = await seedPending();
    await db.expireOpenRequest(e.req.id);
    const afterExpire = await poll(e.req.id, e.pollingToken, "DELETE");
    expect(afterExpire.status).toBe(409);
    expect(afterExpire.body.code).toBe("request_expired");

    // Pending but past TTL: lazy expiry wins over cancel.
    const stale = await seedPending(new Date(Date.now() - 10 * 60_000));
    const staleRes = await poll(stale.req.id, stale.pollingToken, "DELETE");
    expect(staleRes.status).toBe(409);
    expect(staleRes.body.code).toBe("request_expired");
    expect((await db.getOpenRequestById(stale.req.id))!.status).toBe("expired");
    expect(await db.listAdminAudit({ entityRef: String(stale.req.id) }, 10, 0)).toHaveLength(0);
  });

  it("cancelled requests appear in v1 list with status=cancelled (approve-token view included)", async () => {
    const { req, pollingToken } = await seedPending();
    await poll(req.id, pollingToken, "DELETE");
    const { GET } = await import("@/web/pages/api/v1/open-requests");
    const res = (await GET({
      request: new Request("http://x/api/v1/open-requests?status=cancelled", { headers: { Authorization: `Bearer ${approveToken}` } }),
    } as any)) as Response;
    expect(res.status).toBe(200);
    const rows = await res.json();
    const row = rows.find((r: any) => r.id === req.id);
    expect(row).toBeTruthy();
    expect(row.status).toBe("cancelled");
  });
});
