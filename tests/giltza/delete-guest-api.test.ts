import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;


afterAll(async () => {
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

describe("delete_guest: v1 + MCP + console audit (Phase 2A)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let writeTokenId: number;

  async function v1Delete(slug: string, body: unknown, token: string = writeToken) {
    const { DELETE } = await import("@/web/pages/api/v1/guests/[slug]");
    return jsonOf((await DELETE({
      request: new Request(`http://x/api/v1/guests/${slug}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === null ? undefined : JSON.stringify(body),
      }),
      params: { slug },
    } as any)) as Response);
  }

  async function consoleDelete(slug: string) {
    const { DELETE } = await import("@/web/pages/api/giltza/guests/[slug]");
    return jsonOf((await DELETE({
      request: new Request(`http://localhost/api/giltza/guests/${slug}`, { method: "DELETE" }),
      cookies,
      params: { slug },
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

  async function seedGuestWithBindings(name: string) {
    const door = await db.createEntity(
      `${name} Door`,
      `lock.del_${Date.now()}_${Math.floor(Math.random() * 1e6)}`,
      "lock",
      "open",
    );
    const guest = await db.createGuest({
      name,
      geoLat: 40.4168,
      geoLng: -3.7038,
      geoRadiusM: 250,
      passwordHash: db.hashGuestPassword("ClaveFuerte1!"),
      allowMultiDevice: true,
    });
    await db.grantGuestEntity(guest.slug, door.id);
    await db.registerDevice(guest.slug, "device-key-del-001");
    await db.createGuestCredential({
      guestSlug: guest.slug,
      credentialId: `cred-del-${Date.now()}-${Math.floor(Math.random() * 1e6)}`,
      publicKey: "pQECAyYgASFYIPublicKeyExample",
    });
    const req = await db.createOpenRequest({
      guestSlug: guest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken("poll-del"),
    });
    return { guest, door, req };
  }

  beforeAll(async () => {
    // End any inherited handle first, then start from a clean file (see
    // devices-api.test.ts: a load-time unlink under an open WAL handle from
    // a sibling file fails later reads with SQLITE_IOERR).
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    readToken = (await db.createApiToken("Del read", "read")).token;
    const w = await db.createApiToken("Del write", "write");
    writeToken = w.token;
    writeTokenId = w.id;
  });

  it("write token + confirm:true deletes with full cascade; audit row redacted", async () => {
    const { guest, req } = await seedGuestWithBindings("Delete Via V1");

    const res = await v1Delete(guest.slug, { confirm: true });
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });

    expect(await db.getGuestBySlug(guest.slug)).toBeNull();
    expect(await db.getGuestEntities(guest.slug)).toEqual([]);
    expect(await db.countGuestDevices(guest.slug)).toBe(0);
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);
    expect(await db.getOpenRequestById(req.id)).toBeNull();

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.delete" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
    expect(entries[0]!.details).toEqual({ name: "Delete Via V1", active: true, hasGeo: true, geoRadiusM: 250 });
    const serialized = JSON.stringify(entries[0]);
    expect(serialized).not.toContain("scrypt$");
    expect(serialized).not.toContain("40.4168");
    expect(serialized).not.toContain("device-key-del-001");
  });

  it("missing/false confirm is rejected with confirm_required and deletes nothing (no audit row)", async () => {
    const guest = await db.createGuest({ name: "Delete Needs Confirm" });
    for (const body of [{}, { confirm: false }, null, { confirm: "yes" }]) {
      const res = await v1Delete(guest.slug, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code, JSON.stringify(body)).toBe("confirm_required");
    }
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();
    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.delete" }, 10, 0);
    expect(entries).toHaveLength(0);

    const missing = await v1Delete("no-existe-0000", { confirm: true });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("guest_not_found");
  });

  it("read token gets 403 on v1 DELETE", async () => {
    const guest = await db.createGuest({ name: "Delete Read Denied" });
    const res = await v1Delete(guest.slug, { confirm: true }, readToken);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("forbidden_scope");
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();
  });

  it("console DELETE (no confirm, historical behaviour) deletes and audits with the session actor", async () => {
    const guest = await db.createGuest({ name: "Delete Via Console" });
    const res = await consoleDelete(guest.slug);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true });
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.delete" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");

    const again = await consoleDelete(guest.slug);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe("guest_not_found");
  });

  it("MCP delete_guest: invisible to read tokens, destructiveHint, confirm enforced, audited", async () => {
    const list = await rpc({ jsonrpc: "2.0", id: 51, method: "tools/list", params: {} }, readToken);
    const readTools = list.body.result.tools;
    expect(readTools.map((t: any) => t.name)).not.toContain("delete_guest");

    const writeList = await rpc({ jsonrpc: "2.0", id: 52, method: "tools/list", params: {} }, writeToken);
    const delTool = writeList.body.result.tools.find((t: any) => t.name === "delete_guest");
    expect(delTool).toBeTruthy();
    expect(delTool.annotations?.destructiveHint).toBe(true);

    const { guest } = await seedGuestWithBindings("Delete Via MCP");
    const denied = await rpc(
      { jsonrpc: "2.0", id: 53, method: "tools/call", params: { name: "delete_guest", arguments: { slug: guest.slug, confirm: true } } },
      readToken,
    );
    expect(denied.status === 403 || denied.body?.error || denied.body?.result?.isError).toBe(true);
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();

    const ok = await rpc(
      { jsonrpc: "2.0", id: 54, method: "tools/call", params: { name: "delete_guest", arguments: { slug: guest.slug, confirm: true } } },
      writeToken,
    );
    expect(ok.status).toBe(200);
    expect(ok.body.result.isError).toBeUndefined();
    expect(toolText(ok.body)).toEqual({ success: true });
    expect(await db.getGuestBySlug(guest.slug)).toBeNull();

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.delete", actorKind: "api_token" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
  });
});
