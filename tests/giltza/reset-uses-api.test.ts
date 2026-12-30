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

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe("reset_guest_uses: v1 POST + MCP with audit (Phase 2D)", () => {
  let db: typeof import("@/db");
  let readToken: string;
  let writeToken: string;
  let writeTokenId: number;

  async function v1Reset(slug: string, entityId: string, token: string = writeToken) {
    const { POST } = await import("@/web/pages/api/v1/guests/[slug]/entities/[entityId]/reset-uses");
    return jsonOf((await POST({
      request: new Request(`http://x/api/v1/guests/${slug}/entities/${entityId}/reset-uses`, {
        method: "POST",
        headers: { Authorization: `Bearer ${token}` },
      }),
      params: { slug, entityId },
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

  async function seedExhaustedGuest() {
    const door = await db.createEntity(`Reset Door ${uniq()}`, `lock.reset_${uniq()}`, "lock", "open");
    const guest = await db.createGuest({ name: "Reset Uses Guest" });
    await db.setGuestEntities(guest.slug, [{ entityId: door.id, maxUses: 2, resetPolicy: null }]);
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("ok");
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("ok");
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("exhausted");
    return { guest, door };
  }

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    readToken = (await db.createApiToken("Reset read", "read")).token;
    const w = await db.createApiToken("Reset write", "write");
    writeToken = w.token;
    writeTokenId = w.id;
  });

  it("v1 POST by numeric door id zeroes uses, stamps today, restores quota; exactly one audit row", async () => {
    const { guest, door } = await seedExhaustedGuest();

    const res = await v1Reset(guest.slug, String(door.id));
    expect(res.status).toBe(200);
    expect(res.body.success).toBe(true);
    expect(res.body.entityId).toBe(door.id);
    expect(res.body.entity_id).toBe(door.entity_id);
    expect(res.body.previousUses).toBe(2);
    expect(res.body.uses).toBe(0);
    expect(res.body.maxUses).toBe(2);
    expect(res.body.remaining).toBe(2);
    expect(res.body.usesResetAt).toBe(db.localDayString());

    const grant = (await db.getGuestEntityGrant(guest.slug, door.id))!;
    expect(grant.uses).toBe(0);
    expect(grant.usesResetAt).toBe(db.localDayString());
    // Fresh quota: the atomic consume accepts again (DB-level open proof).
    expect(await db.consumeGuestEntityUse(guest.slug, door.id)).toBe("ok");

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.reset_uses" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
    expect(entries[0]!.details).toMatchObject({ entityId: door.id, previousUses: 2, newUses: 0 });
  });

  it("404s: unknown guest, unknown HA entity, known door without grant — stable codes, no audit rows", async () => {
    const { guest } = await seedExhaustedGuest();
    const otherDoor = await db.createEntity(`Other Door ${uniq()}`, `lock.other_${uniq()}`, "lock", "open");

    const noGuest = await v1Reset("no-existe-0000", String(otherDoor.id));
    expect(noGuest.status).toBe(404);
    expect(noGuest.body.code).toBe("guest_not_found");

    const noEntity = await v1Reset(guest.slug, `lock.nope_${uniq()}`);
    expect(noEntity.status).toBe(404);
    expect(noEntity.body.code).toBe("not_found");

    const noGrant = await v1Reset(guest.slug, String(otherDoor.id));
    expect(noGrant.status).toBe(404);
    expect(noGrant.body.code).toBe("entity_not_granted");

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.reset_uses" }, 10, 0);
    expect(entries).toHaveLength(0);
  });

  it("read scope blocked on v1 (403) and MCP tool invisible; MCP reset by HA entity_id works", async () => {
    const { guest, door } = await seedExhaustedGuest();

    const denied = await v1Reset(guest.slug, String(door.id), readToken);
    expect(denied.status).toBe(403);
    expect(denied.body.code).toBe("forbidden_scope");
    expect((await db.getGuestEntityGrant(guest.slug, door.id))!.uses).toBe(2);

    const list = await rpc({ jsonrpc: "2.0", id: 81, method: "tools/list", params: {} }, readToken);
    expect(list.body.result.tools.map((t: any) => t.name)).not.toContain("reset_guest_uses");
    const writeList = await rpc({ jsonrpc: "2.0", id: 82, method: "tools/list", params: {} }, writeToken);
    expect(writeList.body.result.tools.map((t: any) => t.name)).toContain("reset_guest_uses");

    const ok = await rpc(
      { jsonrpc: "2.0", id: 83, method: "tools/call", params: { name: "reset_guest_uses", arguments: { slug: guest.slug, entityId: door.entity_id } } },
      writeToken,
    );
    expect(ok.status).toBe(200);
    expect(ok.body.result.isError).toBeUndefined();
    const payload = toolText(ok.body);
    expect(payload.previousUses).toBe(2);
    expect(payload.uses).toBe(0);
    expect((await db.getGuestEntityGrant(guest.slug, door.id))!.uses).toBe(0);

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.reset_uses" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toMatchObject({ entity_id: door.entity_id, newUses: 0 });
  });
});
