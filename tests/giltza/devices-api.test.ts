import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

// NOTE: no load-time unlink here (unlike sibling files): when this file is
// loaded right after a file that leaves its DB handle open in WAL mode
// (entity-payload), unlinking test.sqlite under that handle makes every
// subsequent read fail with SQLITE_IOERR. Cleanup happens in beforeAll,
// after closeDb() ends any inherited handle.

const STUB_BASE = "http://ha-stub-devices.invalid";
const realFetch = globalThis.fetch;
const savedEnv = { HA_URL: process.env.HA_URL, HA_TOKEN: process.env.HA_TOKEN };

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
    const wal = TEST_DB + "-wal";
    const shm = TEST_DB + "-shm";
    if (existsSync(TEST_DB)) unlinkSync(TEST_DB);
    if (existsSync(wal)) unlinkSync(wal);
    if (existsSync(shm)) unlinkSync(shm);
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

describe("doors in v1 + MCP: discover/create/rename with audit (Phase 2B)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let writeTokenId: number;

  async function consolePost(body: unknown) {
    const { POST } = await import("@/web/pages/api/giltza/devices");
    return jsonOf((await POST({
      request: new Request("http://localhost/api/giltza/devices", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      cookies,
    } as any)) as Response);
  }

  async function v1Create(body: unknown, token: string = writeToken) {
    const { POST } = await import("@/web/pages/api/v1/devices");
    return jsonOf((await POST({
      request: new Request("http://x/api/v1/devices", {
        method: "POST",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
    } as any)) as Response);
  }

  async function v1Patch(id: number, body: unknown, token: string = writeToken) {
    const { PATCH } = await import("@/web/pages/api/v1/devices/[id]");
    return jsonOf((await PATCH({
      request: new Request(`http://x/api/v1/devices/${id}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      params: { id: String(id) },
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

  beforeAll(async () => {
    // End any inherited handle first, then start from a clean file (see the
    // load-time unlink note at the top of this file).
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    readToken = (await db.createApiToken("Dev read", "read")).token;
    const w = await db.createApiToken("Dev write", "write");
    writeToken = w.token;
    writeTokenId = w.id;

    // Stub HA /api/states for the discover parity assertions.
    await db.setConfig("ha_url", STUB_BASE);
    await db.setConfig("ha_token", "stub-token-not-real");
    const states = [
      { entity_id: "lock.stub_front", state: "locked", attributes: { friendly_name: "Stub Front" } },
      { entity_id: "cover.stub_gate", state: "closed", attributes: {} },
      { entity_id: "sensor.stub_temp", state: "21", attributes: {} },
    ];
    globalThis.fetch = (async (input: any) => {
      const url = String(input?.url ?? input ?? "");
      if (url.includes("/api/states")) return new Response(JSON.stringify(states), { status: 200 });
      return new Response("stub: unexpected call", { status: 404 });
    }) as typeof fetch;
  });

  it("discover: v1 read response matches console (filtering + total/domainCounts)", async () => {
    const { GET: consoleDiscover } = await import("@/web/pages/api/giltza/devices/discover");
    const { GET: v1Discover } = await import("@/web/pages/api/v1/devices/discover");

    const c = await jsonOf((await consoleDiscover({
      request: new Request("http://localhost/api/giltza/devices/discover"),
      cookies,
    } as any)) as Response);
    expect(c.status).toBe(200);

    const v = await jsonOf((await v1Discover({
      request: new Request("http://x/api/v1/devices/discover", { headers: { Authorization: `Bearer ${readToken}` } }),
    } as any)) as Response);
    expect(v.status).toBe(200);
    expect(v.body).toEqual(c.body);
    expect(v.body.haReachable).toBe(true);
    const ids = v.body.candidates.map((x: any) => x.entity_id);
    expect(ids).toContain("lock.stub_front");
    expect(ids).toContain("cover.stub_gate");
    expect(ids).not.toContain("sensor.stub_temp");
    expect(v.body.total).toBe(v.body.candidates.length);
    expect(v.body.domainCounts.lock).toBeGreaterThanOrEqual(1);

    // MCP read tool sees the same candidates.
    const mcp = await rpc({ jsonrpc: "2.0", id: 61, method: "tools/call", params: { name: "list_discoverable_devices", arguments: {} } }, readToken);
    expect(mcp.status).toBe(200);
    const payload = toolText(mcp.body);
    expect(payload.candidates.map((x: any) => x.entity_id)).toContain("lock.stub_front");
    expect(payload.total).toBe(v.body.total);
  });

  it("create: identical validation/errors on console POST and v1 POST; 409 duplicate both", async () => {
    const entityId = `lock.create_parity_${uniq()}`;
    const missing = { name: "No entity" };
    const cMiss = await consolePost(missing);
    const vMiss = await v1Create(missing);
    expect(cMiss.status).toBe(400);
    expect(vMiss.status).toBe(400);
    expect(vMiss.body).toEqual(cMiss.body);
    expect(vMiss.body.code).toBe("invalid_body");

    const badPayload = { name: "Bad Payload", entity_id: `lock.bad_payload_${uniq()}`, domain: "lock", service: "open", payload: [1, 2, 3] };
    const cBad = await consolePost(badPayload);
    const vBad = await v1Create(badPayload);
    expect(cBad.status).toBe(400);
    expect(vBad.status).toBe(400);
    expect(vBad.body.code).toBe("invalid_body");

    const created = await v1Create({ name: "Created Via V1", entity_id: entityId, domain: "lock", service: "open" });
    expect(created.status).toBe(201);
    expect(created.body.entity_id).toBe(entityId);
    expect(created.body.name).toBe("Created Via V1");

    const dupConsole = await consolePost({ name: "Dup", entity_id: entityId, domain: "lock", service: "open" });
    expect(dupConsole.status).toBe(409);
    expect(dupConsole.body.code).toBe("conflict");
    const dupV1 = await v1Create({ name: "Dup", entity_id: entityId, domain: "lock", service: "open" });
    expect(dupV1.status).toBe(409);
    expect(dupV1.body).toEqual(dupConsole.body);

    // Exactly one audit row for the successful create; none for the failures.
    const entries = await db.listAdminAudit({ entityRef: entityId, action: "device.create" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
    expect(entries[0]!.entityKind).toBe("device");
  });

  it("read scope cannot create or rename (403) and write tools are invisible in MCP tools/list", async () => {
    const entityId = `lock.read_denied_${uniq()}`;
    const created = await v1Create({ entity_id: entityId, domain: "lock", service: "open" }, readToken);
    expect(created.status).toBe(403);
    expect(created.body.code).toBe("forbidden_scope");

    const list = await rpc({ jsonrpc: "2.0", id: 62, method: "tools/list", params: {} }, readToken);
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).not.toContain("create_device");
    expect(names).not.toContain("rename_device");
    expect(names).toContain("list_discoverable_devices");

    const ok = await v1Create({ entity_id: entityId, domain: "lock", service: "open" });
    expect(ok.status).toBe(201);
    const renamed = await v1Patch(ok.body.id, { name: "Nope" }, readToken);
    expect(renamed.status).toBe(403);
    expect((await db.getEntity(ok.body.id))!.name).toBe(entityId);
  });

  it("rename: only name+payload change; entity_id/domain/service immutable; audit redacted", async () => {
    const entityId = `lock.rename_parity_${uniq()}`;
    const created = await v1Create({ name: "Before Rename", entity_id: entityId, domain: "lock", service: "unlock" });
    expect(created.status).toBe(201);
    const id = created.body.id;

    const renamed = await v1Patch(id, {
      name: "After Rename",
      entity_id: "lock.attacker_changed",
      domain: "cover",
      service: "close",
      payload: { code: "999991", position: 80 },
    });
    expect(renamed.status).toBe(200);
    expect(renamed.body.name).toBe("After Rename");
    expect(renamed.body.entity_id).toBe(entityId);
    expect(renamed.body.domain).toBe("lock");
    expect(renamed.body.service).toBe("unlock");
    expect(renamed.body.payload).toContain("999991");

    const stored = (await db.getEntity(id))!;
    expect(stored.entity_id).toBe(entityId);
    expect(stored.domain).toBe("lock");

    const entries = await db.listAdminAudit({ entityRef: entityId, action: "device.rename" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toMatchObject({
      name: { before: "Before Rename", after: "After Rename" },
      payloadChanged: true,
    });
    expect(JSON.stringify(entries[0])).not.toContain("999991");

    // Console PUT parity for errors.
    const { PUT } = await import("@/web/pages/api/giltza/devices/[id]");
    const emptyName = await jsonOf((await PUT({
      request: new Request(`http://localhost/api/giltza/devices/${id}`, { method: "PUT", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ name: "  " }) }),
      cookies,
      params: { id: String(id) },
    } as any)) as Response);
    expect(emptyName.status).toBe(400);
    const v1Empty = await v1Patch(id, { name: "  " });
    expect(v1Empty.status).toBe(400);
    expect(v1Empty.body).toEqual(emptyName.body);

    const v1Missing = await v1Patch(987654321, { name: "Nadie" });
    expect(v1Missing.status).toBe(404);
    expect(v1Missing.body.code).toBe("not_found");
  });

  it("console create/delete audit with the session actor; delete stays console-only", async () => {
    const entityId = `lock.console_door_${uniq()}`;
    const created = await consolePost({ name: "Console Door", entity_id: entityId, domain: "lock", service: "open" });
    expect(created.status).toBe(201);

    let entries = await db.listAdminAudit({ entityRef: entityId, action: "device.create" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");

    const { DELETE: v1DeviceDelete } = await import("@/web/pages/api/v1/devices/[id]") as any;
    expect(v1DeviceDelete).toBeUndefined();

    const { DELETE } = await import("@/web/pages/api/giltza/devices/[id]");
    const del = await jsonOf((await DELETE({
      request: new Request(`http://localhost/api/giltza/devices/${created.body.id}`, { method: "DELETE" }),
      cookies,
      params: { id: String(created.body.id) },
    } as any)) as Response);
    expect(del.status).toBe(200);
    expect(await db.getEntity(created.body.id)).toBeNull();

    entries = await db.listAdminAudit({ entityRef: entityId, action: "device.delete" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");
    expect(entries[0]!.details).toMatchObject({ name: "Console Door", entity_id: entityId });
  });

  it("MCP create_device + rename_device work for write tokens and audit as api_token", async () => {
    const entityId = `lock.mcp_door_${uniq()}`;
    const created = await rpc(
      { jsonrpc: "2.0", id: 63, method: "tools/call", params: { name: "create_device", arguments: { name: "MCP Door", entity_id: entityId, domain: "lock", service: "open" } } },
      writeToken,
    );
    expect(created.status).toBe(200);
    expect(created.body.result.isError).toBeUndefined();
    const door = toolText(created.body);
    expect(door.entity_id).toBe(entityId);

    const renamed = await rpc(
      { jsonrpc: "2.0", id: 64, method: "tools/call", params: { name: "rename_device", arguments: { id: door.id, name: "MCP Door Renamed" } } },
      writeToken,
    );
    expect(renamed.body.result.isError).toBeUndefined();
    expect(toolText(renamed.body).name).toBe("MCP Door Renamed");
    expect((await db.getEntity(door.id))!.entity_id).toBe(entityId);

    const entries = await db.listAdminAudit({ entityRef: entityId, entityKind: undefined as never }, 10, 0);
    expect(entries.length).toBeGreaterThanOrEqual(2);
    expect(entries.every((e) => e.actorKind === "api_token")).toBe(true);
  });
});
