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

const ACCEPT = "application/json, text/event-stream";

describe("MCP resources giltza://status|guests|devices (Phase 4D)", () => {
  let db: typeof import("@/db");
  let readToken: string;
  let writeToken: string;
  let approveToken: string;
  let seededSlug = "";

  async function rpc(body: unknown, token: string) {
    const { POST } = await import("@/web/pages/mcp");
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: ACCEPT,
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

  const resourceText = (body: any): any => {
    const raw = body?.result?.contents?.[0]?.text;
    if (!raw) return null;
    try { return JSON.parse(raw); } catch { return raw; }
  };

  beforeAll(async () => {
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    readToken = (await db.createApiToken("Res read", "read")).token;
    writeToken = (await db.createApiToken("Res write", "write")).token;
    approveToken = (await db.createApiToken("Res approve", "approve")).token;
    const guest = await db.createGuest({ name: "Resource Guest", geoLat: 40.4168, geoLng: -3.7038, geoRadiusM: 200 });
    seededSlug = guest.slug;
    await db.createEntity("Resource Door", `lock.resource_${Date.now()}`, "lock", "open");
  });

  it("resources/list visibility per scope: read/write see all three, approve sees none", async () => {
    for (const token of [readToken, writeToken]) {
      const res = await rpc({ jsonrpc: "2.0", id: 301, method: "resources/list", params: {} }, token);
      expect(res.status).toBe(200);
      const uris = res.body.result.resources.map((r: any) => r.uri).sort();
      expect(uris).toEqual(["giltza://devices", "giltza://guests", "giltza://status"]);
    }
    const approve = await rpc({ jsonrpc: "2.0", id: 302, method: "resources/list", params: {} }, approveToken);
    // No resources are registered for approve tokens, so the SDK does not
    // advertise/handle resources/list at all (JSON-RPC error) or returns an
    // empty list — either way nothing giltza:// is offered.
    const offered = approve.body?.result?.resources ?? [];
    expect(offered).toEqual([]);
    expect(JSON.stringify(approve.body)).not.toContain("giltza://");
  });

  it("resource reads equal tool outputs for the same scope (guests/devices/status)", async () => {
    const guestsTool = toolText((await rpc(
      { jsonrpc: "2.0", id: 303, method: "tools/call", params: { name: "list_guests", arguments: {} } },
      writeToken,
    )).body);
    const guestsRes = await rpc({ jsonrpc: "2.0", id: 304, method: "resources/read", params: { uri: "giltza://guests" } }, writeToken);
    expect(guestsRes.status).toBe(200);
    expect(guestsRes.body.result.contents[0].uri).toBe("giltza://guests");
    expect(resourceText(guestsRes.body)).toEqual(guestsTool);

    const devicesTool = toolText((await rpc(
      { jsonrpc: "2.0", id: 305, method: "tools/call", params: { name: "list_devices", arguments: {} } },
      readToken,
    )).body);
    const devicesRes = await rpc({ jsonrpc: "2.0", id: 306, method: "resources/read", params: { uri: "giltza://devices" } }, readToken);
    expect(resourceText(devicesRes.body)).toEqual(devicesTool);

    const statusRes = await rpc({ jsonrpc: "2.0", id: 307, method: "resources/read", params: { uri: "giltza://status" } }, readToken);
    const statusPayload = resourceText(statusRes.body);
    expect(typeof statusPayload.appVersion).toBe("string");
    expect(statusPayload.counts.guests).toBeGreaterThanOrEqual(1);
    expect(statusPayload.setup).toBeTruthy();
  });

  it("redaction parity: read token resources carry no slug/exact geo; write keeps full payload", async () => {
    const readRes = await rpc({ jsonrpc: "2.0", id: 308, method: "resources/read", params: { uri: "giltza://guests" } }, readToken);
    const readGuests = resourceText(readRes.body);
    const mine = readGuests.find((g: any) => g.name === "Resource Guest");
    expect(mine).toBeTruthy();
    expect(mine.slug).toBeUndefined();
    expect(mine.geoLat).toBeUndefined();
    expect(mine.geoLng).toBeUndefined();
    expect(JSON.stringify(readGuests)).not.toContain(seededSlug);

    const writeRes = await rpc({ jsonrpc: "2.0", id: 309, method: "resources/read", params: { uri: "giltza://guests" } }, writeToken);
    const writeGuests = resourceText(writeRes.body);
    const full = writeGuests.find((g: any) => g.name === "Resource Guest");
    expect(full.slug).toBe(seededSlug);
    expect(full.geoLat).toBeCloseTo(40.4168);
  });

  it("approve token cannot read guest/device/status resources (not registered -> error)", async () => {
    for (const uri of ["giltza://guests", "giltza://devices", "giltza://status"]) {
      const res = await rpc({ jsonrpc: "2.0", id: 310, method: "resources/read", params: { uri } }, approveToken);
      const failed = res.status !== 200 || !!res.body?.error || !!res.body?.result?.isError || !res.body?.result?.contents?.length;
      expect(failed, uri).toBe(true);
    }
  });
});
