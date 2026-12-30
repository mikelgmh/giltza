import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
// No load-time unlink (see devices-api.test.ts): cleanup runs in beforeAll
// after closeDb() so a still-open inherited WAL handle is never orphaned.
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

afterAll(async () => {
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

describe("binding recovery: unlink-all + revoke-one passkey (Phase 2C)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let writeTokenId: number;

  async function v1Unlink(slug: string, body: unknown, token: string = writeToken) {
    const { DELETE } = await import("@/web/pages/api/v1/guests/[slug]/devices");
    return jsonOf((await DELETE({
      request: new Request(`http://x/api/v1/guests/${slug}/devices`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === null ? undefined : JSON.stringify(body),
      }),
      params: { slug },
    } as any)) as Response);
  }

  async function v1Revoke(slug: string, credentialId: string, body: unknown, token: string = writeToken) {
    const { DELETE } = await import("@/web/pages/api/v1/guests/[slug]/credentials/[credentialId]");
    return jsonOf((await DELETE({
      request: new Request(`http://x/api/v1/guests/${slug}/credentials/${credentialId}`, {
        method: "DELETE",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: body === null ? undefined : JSON.stringify(body),
      }),
      params: { slug, credentialId },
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

  async function seedBoundGuest(name: string) {
    const guest = await db.createGuest({ name });
    await db.registerDevice(guest.slug, `device-key-a-${uniq()}`);
    await db.registerDevice(guest.slug, `device-key-b-${uniq()}`);
    const credA = `cred-a-${uniq()}`;
    const credB = `cred-b-${uniq()}`;
    await db.createGuestCredential({ guestSlug: guest.slug, credentialId: credA, publicKey: "pQECAyYgASFYIPublicKeyA" });
    await db.createGuestCredential({ guestSlug: guest.slug, credentialId: credB, publicKey: "pQECAyYgASFYIPublicKeyB" });
    return { guest, credA, credB };
  }

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    readToken = (await db.createApiToken("Bind read", "read")).token;
    const w = await db.createApiToken("Bind write", "write");
    writeToken = w.token;
    writeTokenId = w.id;
  });

  it("v1 unlink-all: confirm enforced, cascade counts, exactly one audit row, guest survives", async () => {
    const { guest } = await seedBoundGuest("Unlink Via V1");

    for (const body of [{}, { confirm: false }, null]) {
      const res = await v1Unlink(guest.slug, body);
      expect(res.status, JSON.stringify(body)).toBe(400);
      expect(res.body.code, JSON.stringify(body)).toBe("confirm_required");
    }
    expect(await db.countGuestDevices(guest.slug)).toBe(2);
    expect(await db.listAdminAudit({ entityRef: guest.slug, action: "guest.unlink_devices" }, 10, 0)).toHaveLength(0);

    const denied = await v1Unlink(guest.slug, { confirm: true }, readToken);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("forbidden_scope");

    const missing = await v1Unlink("no-existe-0000", { confirm: true });
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("guest_not_found");

    const ok = await v1Unlink(guest.slug, { confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ success: true, removed: 2 });
    expect(await db.countGuestDevices(guest.slug)).toBe(0);
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.unlink_devices" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
    expect(entries[0]!.details).toEqual({ removedDevices: 2, removedCredentials: 2 });
    expect(JSON.stringify(entries[0])).not.toContain("device-key");
    expect(JSON.stringify(entries[0])).not.toContain("pQECAyYg");
  });

  it("console unlink-all (no confirm) mirrors semantics and audits the session actor", async () => {
    const { guest } = await seedBoundGuest("Unlink Via Console");
    const { DELETE } = await import("@/web/pages/api/giltza/guests/[slug]/devices");
    const res = await jsonOf((await DELETE({
      request: new Request(`http://localhost/api/giltza/guests/${guest.slug}/devices`, { method: "DELETE" }),
      cookies,
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, removed: 2 });
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.unlink_devices" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");
  });

  it("v1 revoke-one: only that credential goes; devices/other credential intact; audit minimal", async () => {
    const { guest, credA, credB } = await seedBoundGuest("Revoke Via V1");

    const noConfirm = await v1Revoke(guest.slug, credA, {});
    expect(noConfirm.status).toBe(400);
    expect(noConfirm.body.code).toBe("confirm_required");

    const denied = await v1Revoke(guest.slug, credA, { confirm: true }, readToken);
    expect(denied.status).toBe(403);

    const unknown = await v1Revoke(guest.slug, "cred-nope", { confirm: true });
    expect(unknown.status).toBe(404);
    expect(unknown.body.code).toBe("credential_not_found");

    const ok = await v1Revoke(guest.slug, credA, { confirm: true });
    expect(ok.status).toBe(200);
    expect(ok.body).toEqual({ success: true, removed: 1 });

    const remaining = await db.listGuestCredentials(guest.slug);
    expect(remaining.map((c) => c.credentialId)).toEqual([credB]);
    expect(await db.countGuestDevices(guest.slug)).toBe(2);
    expect(await db.getGuestBySlug(guest.slug)).not.toBeNull();

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.revoke_passkey" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.details).toEqual({ credentialId: credA });
    expect(JSON.stringify(entries[0])).not.toContain("pQECAyYg");
  });

  it("console revoke-one (body credentialId) still works and audits the session actor", async () => {
    const { guest, credA, credB } = await seedBoundGuest("Revoke Via Console");
    const { DELETE } = await import("@/web/pages/api/giltza/guests/[slug]/credentials");
    const res = await jsonOf((await DELETE({
      request: new Request(`http://localhost/api/giltza/guests/${guest.slug}/credentials`, {
        method: "DELETE",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ credentialId: credA }),
      }),
      cookies,
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(res.status).toBe(200);
    expect(res.body).toEqual({ success: true, removed: 1 });
    expect((await db.listGuestCredentials(guest.slug)).map((c) => c.credentialId)).toEqual([credB]);

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.revoke_passkey" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");
  });

  it("MCP: read tokens see neither tool; write unlink + revoke work with destructiveHint", async () => {
    const list = await rpc({ jsonrpc: "2.0", id: 71, method: "tools/list", params: {} }, readToken);
    const readNames = list.body.result.tools.map((t: any) => t.name);
    expect(readNames).not.toContain("unlink_guest_devices");
    expect(readNames).not.toContain("revoke_guest_passkey");

    const writeList = await rpc({ jsonrpc: "2.0", id: 72, method: "tools/list", params: {} }, writeToken);
    const tools = writeList.body.result.tools;
    expect(tools.find((t: any) => t.name === "unlink_guest_devices")?.annotations?.destructiveHint).toBe(true);
    expect(tools.find((t: any) => t.name === "revoke_guest_passkey")?.annotations?.destructiveHint).toBe(true);

    const { guest, credA, credB } = await seedBoundGuest("Bindings Via MCP");
    const revoked = await rpc(
      { jsonrpc: "2.0", id: 73, method: "tools/call", params: { name: "revoke_guest_passkey", arguments: { slug: guest.slug, credentialId: credA, confirm: true } } },
      writeToken,
    );
    expect(revoked.body.result.isError).toBeUndefined();
    expect(toolText(revoked.body)).toEqual({ success: true, removed: 1 });
    expect((await db.listGuestCredentials(guest.slug)).map((c) => c.credentialId)).toEqual([credB]);

    const deniedRead = await rpc(
      { jsonrpc: "2.0", id: 74, method: "tools/call", params: { name: "unlink_guest_devices", arguments: { slug: guest.slug, confirm: true } } },
      readToken,
    );
    expect(deniedRead.status === 403 || deniedRead.body?.error || deniedRead.body?.result?.isError).toBe(true);
    expect(await db.countGuestDevices(guest.slug)).toBe(2);

    const unlinked = await rpc(
      { jsonrpc: "2.0", id: 75, method: "tools/call", params: { name: "unlink_guest_devices", arguments: { slug: guest.slug, confirm: true } } },
      writeToken,
    );
    expect(unlinked.body.result.isError).toBeUndefined();
    expect(await db.countGuestDevices(guest.slug)).toBe(0);
    expect(await db.countGuestCredentials(guest.slug)).toBe(0);
  });
});
