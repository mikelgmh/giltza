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
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };
let serviceCalls = 0;
let stubEntityId = "";
let stubState = "locked";

afterAll(async () => {
  globalThis.fetch = realFetch;
  if (savedEnv.HA_URL === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedEnv.HA_URL;
  if (savedEnv.HA_TOKEN === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedEnv.HA_TOKEN;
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

const STRONG = "TokenClave1!";
const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;
const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

describe("approve token scope: minting, capabilities, decisions, audit (Phase 3)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let approveToken: string;
  let approveTokenId: number;

  async function v1Decide(id: number, decision: "approve" | "deny", body: unknown, token: string) {
    const mod = await import(`@/web/pages/api/v1/open-requests/[id]/${decision}`);
    return jsonOf((await mod.POST({
      request: new Request(`http://x/api/v1/open-requests/${id}/${decision}`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === null ? undefined : JSON.stringify(body),
      }),
      params: { id: String(id) },
    } as any)) as Response);
  }

  async function v1Get(path: string, token: string) {
    const routes: Record<string, string> = {
      guests: "@/web/pages/api/v1/guests",
      activity: "@/web/pages/api/v1/activity",
      status: "@/web/pages/api/v1/status",
      devices: "@/web/pages/api/v1/devices",
    };
    const key = path.split("?")[0];
    const { GET } = await import(routes[key]);
    return jsonOf((await GET({
      request: new Request(`http://x/api/v1/${path}`, { headers: { Authorization: `Bearer ${token}` } }),
    } as any)) as Response);
  }

  async function rpc(body: unknown, token: string) {
    const { POST } = await import("@/web/pages/mcp");
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        Authorization: `Bearer ${token}`,
      },
      body: JSON.stringify(body),
    });
    const res = (await POST({ request } as any)) as Response;
    let parsed: any = null;
    try { parsed = await res.json(); } catch {}
    return { status: res.status, body: parsed };
  }

  const toolText = (body: any): any => {
    const raw = body?.result?.content?.[0]?.text;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return raw; }
  };

  async function seedPending(opts: { geo?: boolean } = {}) {
    const door = await db.createEntity(`Approve Door ${uniq()}`, `lock.approve_${uniq()}`, "lock", "unlock");
    const guest = await db.createGuest({
      name: "Approve Guest",
      expiryPreset: "permanent",
      active: 1,
      requireApproval: true,
      geoLat: opts.geo ? 40.4168 : null,
      geoLng: opts.geo ? -3.7038 : null,
      geoRadiusM: opts.geo ? 200 : null,
    });
    await db.grantGuestEntity(guest.slug, door.id);
    stubEntityId = door.entity_id;
    stubState = "locked";
    const req = await db.createOpenRequest({
      guestSlug: guest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken(`poll-${uniq()}`),
      ip: "203.0.113.7",
      userAgent: UA,
      geoLat: opts.geo ? 40.417 : null,
      geoLng: opts.geo ? -3.704 : null,
      geoAccuracy: opts.geo ? 12 : null,
    });
    return { guest, door, req };
  }

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    await db.deleteAllLocalAccounts();
    await db.createLocalAccount("approveadmin", STRONG);
    cookies = await adminCookies();

    readToken = (await db.createApiToken("Approve-suite read", "read")).token;
    writeToken = (await db.createApiToken("Approve-suite write", "write")).token;
    const appr = await db.createApiToken("Approve-suite approve", "approve");
    approveToken = appr.token;
    approveTokenId = appr.id;
    expect(appr.scope).toBe("approve");

    // Stub HA (same pattern as open-requests.test.ts).
    process.env.HA_URL = STUB_BASE;
    process.env.HA_TOKEN = "stub-token-not-real";
    await db.setConfig("ha_url", STUB_BASE);
    await db.setConfig("ha_token", "stub-token-not-real");
    globalThis.fetch = (async (input: any, init?: any) => {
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

  it("minting: approve requires the same step-up as write; read does not; invalid scope rejected", async () => {
    const { POST } = await import("@/web/pages/api/giltza/tokens");
    const mint = async (body: unknown, jar: Cookies = cookies) =>
      jsonOf((await POST({
        request: new Request("http://localhost/api/giltza/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        cookies: jar,
      } as any)) as Response);

    const noStepUp = await mint({ name: "Approve no stepup", scope: "approve" });
    expect(noStepUp.status).toBe(400);
    expect(noStepUp.body.code).toBe("invalid_body");
    expect(noStepUp.body.field).toBe("currentPassword");
    expect(noStepUp.body.error).toContain("approve token");

    const wrong = await mint({ name: "Approve wrong pw", scope: "approve", currentPassword: "WrongClave1!" });
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe("invalid_current_password");

    const ok = await mint({ name: "Approve mint ok", scope: "approve", currentPassword: STRONG });
    expect(ok.status).toBe(201);
    expect(ok.body.scope).toBe("approve");
    expect(ok.body.token.startsWith("gz_")).toBe(true);

    const readOk = await mint({ name: "Read no stepup", scope: "read" });
    expect(readOk.status).toBe(201);
    expect(readOk.body.scope).toBe("read");

    const bad = await mint({ name: "Bad scope", scope: "admin", currentPassword: STRONG });
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("invalid_body");

    // An approve token itself cannot mint tokens (console route is session-only).
    const { POST: postTokens } = await import("@/web/pages/api/giltza/tokens");
    const asApprove = await jsonOf((await postTokens({
      request: new Request("http://localhost/api/giltza/tokens", {
        method: "POST",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Escalation", scope: "approve", currentPassword: STRONG }),
      }),
      cookies: { get: () => undefined },
    } as any)) as Response);
    expect(asApprove.status).toBe(403);
  });

  it("write and read tokens get 403 on approve/deny endpoints (deliberate policy preserved)", async () => {
    const { req } = await seedPending();
    serviceCalls = 0;
    for (const token of [writeToken, readToken]) {
      for (const decision of ["approve", "deny"] as const) {
        const res = await v1Decide(req.id, decision, { confirm: true }, token);
        expect(res.status, decision).toBe(403);
        expect(res.body.code, decision).toBe("forbidden_scope");
      }
    }
    expect((await db.getOpenRequestById(req.id))!.status).toBe("pending");
    expect(serviceCalls).toBe(0);
    expect(await db.listAdminAudit({ entityRef: String(req.id), entityKind: "open_request" }, 10, 0)).toHaveLength(0);
  });

  it("approve token: 403 on guests/devices/activity/status reads and guest/device mutations", async () => {
    const { guest } = await seedPending();
    for (const path of ["guests", "activity", "status", "devices"]) {
      const res = await v1Get(path, approveToken);
      expect(res.status, path).toBe(403);
      expect(res.body.code, path).toBe("forbidden_scope");
    }

    const { POST: createGuest } = await import("@/web/pages/api/v1/guests");
    const create = await jsonOf((await createGuest({
      request: new Request("http://x/api/v1/guests", {
        method: "POST",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Should Fail" }),
      }),
    } as any)) as Response);
    expect(create.status).toBe(403);

    const { PUT } = await import("@/web/pages/api/v1/guests/[slug]");
    const put = await jsonOf((await PUT({
      request: new Request(`http://x/api/v1/guests/${guest.slug}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Nope" }),
      }),
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(put.status).toBe(403);

    const { DELETE } = await import("@/web/pages/api/v1/guests/[slug]");
    const del = await jsonOf((await DELETE({
      request: new Request(`http://x/api/v1/guests/${guest.slug}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ confirm: true }),
      }),
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(del.status).toBe(403);
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();

    const { POST: createDevice } = await import("@/web/pages/api/v1/devices");
    const dev = await jsonOf((await createDevice({
      request: new Request("http://x/api/v1/devices", {
        method: "POST",
        headers: { Authorization: `Bearer ${approveToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ entity_id: `lock.nope_${uniq()}`, domain: "lock", service: "open" }),
      }),
    } as any)) as Response);
    expect(dev.status).toBe(403);
  });

  it("approve token lists pending requests with the write-level view (geo gated by geofencing)", async () => {
    const geo = await seedPending({ geo: true });
    const plain = await seedPending();
    const { GET } = await import("@/web/pages/api/v1/open-requests");
    const res = (await GET({
      request: new Request("http://x/api/v1/open-requests?status=pending", { headers: { Authorization: `Bearer ${approveToken}` } }),
    } as any)) as Response;
    expect(res.status).toBe(200);
    const rows = await res.json();

    const geoRow = rows.find((r: any) => r.id === geo.req.id);
    expect(geoRow.ip).toBe("203.0.113.7");
    expect(geoRow.userAgent).toBe(UA);
    expect(geoRow.geoLat).toBeCloseTo(40.417);
    expect(geoRow.distanceM).toBeTypeOf("number");

    const plainRow = rows.find((r: any) => r.id === plain.req.id);
    expect(plainRow.ip).toBe("203.0.113.7");
    expect(plainRow.geoLat).toBeNull();
  });

  it("happy path: confirm enforced, approve executes exactly once, replay is a no-op, one audit row", async () => {
    const { guest, door, req } = await seedPending();
    serviceCalls = 0;

    for (const body of [{}, { confirm: false }, null]) {
      const res = await v1Decide(req.id, "approve", body, approveToken);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code, JSON.stringify(body)).toBe("confirm_required");
    }
    expect((await db.getOpenRequestById(req.id))!.status).toBe("pending");
    expect(serviceCalls).toBe(0);
    expect(await db.listAdminAudit({ entityRef: String(req.id) }, 10, 0)).toHaveLength(0);

    const ok = await v1Decide(req.id, "approve", { confirm: true }, approveToken);
    expect(ok.status).toBe(200);
    expect(ok.body.status).toBe("approved");
    expect(ok.body.decidedBy).toBe("api_token");
    expect(ok.body.decidedVia).toBe(`token:${approveTokenId}`);
    expect(ok.body.result.success).toBe(true);
    expect(serviceCalls).toBe(1);
    const grants = await db.getGuestEntities(guest.slug);
    expect(grants.find((g) => g.id === door.id)?.uses).toBe(1);

    const again = await v1Decide(req.id, "approve", { confirm: true }, approveToken);
    expect(again.status).toBe(200);
    expect(again.body.result.success).toBe(true);
    expect(serviceCalls).toBe(1);

    const entries = await db.listAdminAudit({ entityRef: String(req.id), action: "open_request.approve" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(approveTokenId));
    expect(entries[0]!.actorScope).toBe("approve");
    expect(entries[0]!.entityKind).toBe("open_request");
    expect(entries[0]!.details).toMatchObject({ requestId: req.id, status: "approved", entityId: door.entity_id });
    expect(JSON.stringify(entries[0])).not.toContain(approveToken);
  });

  it("deny path: marks denied without execution, audited once; later approve conflicts", async () => {
    const { req } = await seedPending();
    serviceCalls = 0;

    const denied = await v1Decide(req.id, "deny", { confirm: true }, approveToken);
    expect(denied.status).toBe(200);
    expect(denied.body.status).toBe("denied");
    expect(denied.body.decidedBy).toBe("api_token");
    expect(serviceCalls).toBe(0);

    const late = await v1Decide(req.id, "approve", { confirm: true }, approveToken);
    expect(late.status).toBe(409);
    expect(late.body.code).toBe("request_not_pending");
    expect(serviceCalls).toBe(0);

    const entries = await db.listAdminAudit({ entityRef: String(req.id), action: "open_request.deny" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toMatchObject({ requestId: req.id, status: "denied" });
  });

  it("expired request cannot be approved (409 request_expired, no execution, no audit)", async () => {
    const { req } = await seedPending();
    await db.expireOpenRequest(req.id);
    serviceCalls = 0;
    const res = await v1Decide(req.id, "approve", { confirm: true }, approveToken);
    expect(res.status).toBe(409);
    expect(res.body.code).toBe("request_expired");
    expect(serviceCalls).toBe(0);
    expect(await db.listAdminAudit({ entityRef: String(req.id) }, 10, 0)).toHaveLength(0);
  });

  it("MCP: approve tokens see only open-request tools; write/read get 403 and no visibility; decisions work", async () => {
    const list = (id: number, token: string) => rpc({ jsonrpc: "2.0", id, method: "tools/list", params: {} }, token);

    const approveList = await list(91, approveToken);
    const approveNames = approveList.body.result.tools.map((t: any) => t.name);
    expect(approveNames).toContain("list_open_requests");
    expect(approveNames).toContain("approve_open_request");
    expect(approveNames).toContain("deny_open_request");
    for (const hidden of ["list_guests", "get_guest", "list_devices", "get_activity", "get_status", "create_guest", "update_guest", "delete_guest", "create_device", "rename_device"]) {
      expect(approveNames, hidden).not.toContain(hidden);
    }

    for (const [label, token] of [["write", writeToken], ["read", readToken]] as const) {
      const names = (await list(92, token)).body.result.tools.map((t: any) => t.name);
      expect(names, label).not.toContain("approve_open_request");
      expect(names, label).not.toContain("deny_open_request");
      const call = await rpc(
        { jsonrpc: "2.0", id: 93, method: "tools/call", params: { name: "approve_open_request", arguments: { id: 1, confirm: true } } },
        token,
      );
      expect(call.status, label).toBe(403);
    }

    // Approve token calling read/write tools directly: clean 403 either way.
    for (const name of ["list_guests", "create_guest"]) {
      const call = await rpc(
        { jsonrpc: "2.0", id: 94, method: "tools/call", params: { name, arguments: name === "create_guest" ? { name: "Nope" } : {} } },
        approveToken,
      );
      expect(call.status === 403 || call.body?.error, name).toBeTruthy();
    }

    // list_open_requests views per scope via MCP.
    const { req } = await seedPending({ geo: true });
    const readCall = await rpc(
      { jsonrpc: "2.0", id: 95, method: "tools/call", params: { name: "list_open_requests", arguments: { status: "pending" } } },
      readToken,
    );
    const readRow = toolText(readCall.body).requests.find((r: any) => r.id === req.id);
    expect(readRow.ip).toBeUndefined();
    expect(readRow.geoLat).toBeUndefined();
    expect(readRow.guestSlug).toBeUndefined();

    const approveCall = await rpc(
      { jsonrpc: "2.0", id: 96, method: "tools/call", params: { name: "list_open_requests", arguments: { status: "pending" } } },
      approveToken,
    );
    const approveRow = toolText(approveCall.body).requests.find((r: any) => r.id === req.id);
    expect(approveRow.ip).toBe("203.0.113.7");
    expect(approveRow.geoLat).toBeCloseTo(40.417);

    // Happy path over MCP.
    serviceCalls = 0;
    const approved = await rpc(
      { jsonrpc: "2.0", id: 97, method: "tools/call", params: { name: "approve_open_request", arguments: { id: req.id, confirm: true } } },
      approveToken,
    );
    expect(approved.body.result.isError).toBeUndefined();
    expect(toolText(approved.body).status).toBe("approved");
    expect(serviceCalls).toBe(1);
    const entries = await db.listAdminAudit({ entityRef: String(req.id), action: "open_request.approve" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorScope).toBe("approve");
  });

  it("an approve token alone cannot open a door: guest /open still requires slug + deviceKey", async () => {
    const { guest } = await seedPending();
    serviceCalls = 0;
    const { POST } = await import("@/web/pages/api/giltza/open");
    for (const body of [{}, { slug: guest.slug }]) {
      const res = (await POST({
        request: new Request("http://localhost/api/giltza/open", {
          method: "POST",
          headers: { "Content-Type": "application/json", Authorization: `Bearer ${approveToken}` },
          body: JSON.stringify(body),
        }),
        clientAddress: "203.0.113.7",
      } as any)) as Response;
      expect(res.status).toBe(400);
    }
    expect(serviceCalls).toBe(0);
  });

  it("epoch: password-change epoch bump invalidates approve tokens like other scopes (runs last)", async () => {
    const fresh = await db.createApiToken("Epoch approve", "approve");
    const { authenticateApiToken } = await import("@/shared/api-auth");
    const before = await authenticateApiToken(
      new Request("http://x/api/v1/open-requests", { headers: { Authorization: `Bearer ${fresh.token}` } }),
      "approve",
    );
    expect(before.ok).toBe(true);

    await db.bumpApiTokenEpoch();
    const after = await authenticateApiToken(
      new Request("http://x/api/v1/open-requests", { headers: { Authorization: `Bearer ${fresh.token}` } }),
      "approve",
    );
    expect(after.ok).toBe(false);
    if (!after.ok) {
      expect(after.response.status).toBe(401);
      expect((await after.response.clone().json()).code).toBe("token_epoch_mismatch");
    }
  });
});
