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

async function jsonOf(res: Response) {
  let parsed: any = null;
  try { parsed = await res.json(); } catch {}
  return { status: res.status, body: parsed };
}

const UA = "Mozilla/5.0 (iPhone; CPU iPhone OS 17_0 like Mac OS X) AppleWebKit/605.1.15";

describe("list_open_requests: v1 GET + MCP redaction by scope (Phase 1C)", () => {
  let db: typeof import("@/db");
  let readToken: string;
  let writeToken: string;
  let geoReqId: number;
  let plainReqId: number;
  let legacyGeoReqId: number;

  async function v1List(query: string, token: string) {
    const { GET } = await import("@/web/pages/api/v1/open-requests");
    return GET({
      request: new Request(`http://x/api/v1/open-requests${query}`, { headers: { Authorization: `Bearer ${token}` } }),
    } as any) as Promise<Response>;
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
    // End any inherited handle first, then start from a clean file (see
    // devices-api.test.ts: a load-time unlink under an open WAL handle from
    // a sibling file fails later reads with SQLITE_IOERR).
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    readToken = (await db.createApiToken("OR read", "read")).token;
    writeToken = (await db.createApiToken("OR write", "write")).token;

    const door = await db.createEntity("Front Door OR", `lock.front_door_or_${Date.now()}_${Math.floor(Math.random() * 1e6)}`, "lock", "open");
    const geoGuest = await db.createGuest({ name: "Geo Requester", geoLat: 40.4168, geoLng: -3.7038, geoRadiusM: 200 });
    const plainGuest = await db.createGuest({ name: "Plain Requester" });

    const geoReq = await db.createOpenRequest({
      guestSlug: geoGuest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken("poll-geo"),
      ip: "203.0.113.7",
      userAgent: UA,
      geoLat: 40.417,
      geoLng: -3.704,
      geoAccuracy: 12,
      deviceLabel: "iPhone de Geo",
    });
    geoReqId = geoReq.id;

    const plainReq = await db.createOpenRequest({
      guestSlug: plainGuest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken("poll-plain"),
      ip: "198.51.100.9",
      userAgent: UA,
      deviceLabel: "Android de Plain",
    });
    plainReqId = plainReq.id;

    // Legacy-style row: coordinates stored even though the access has no
    // geofencing — the write view must still gate them out.
    const legacyReq = await db.createOpenRequest({
      guestSlug: plainGuest.slug,
      entityId: door.entity_id,
      pollTokenHash: db.hashPollToken("poll-legacy"),
      ip: "198.51.100.10",
      userAgent: UA,
      geoLat: 41.0,
      geoLng: 2.0,
      geoAccuracy: 30,
    });
    legacyGeoReqId = legacyReq.id;
  });

  it("read scope gets the sanitised view: no slug, no ip/user-agent, no geo", async () => {
    const res = await v1List("", readToken); // default status=pending
    expect(res.status).toBe(200);
    const rows = await res.json();
    expect(Array.isArray(rows)).toBe(true);
    expect(Number(res.headers.get("X-Total-Count"))).toBeGreaterThanOrEqual(3);

    const geoRow = rows.find((r: any) => r.id === geoReqId);
    expect(geoRow).toBeTruthy();
    expect(geoRow.status).toBe("pending");
    expect(geoRow.guestName).toBe("Geo Requester");
    expect(geoRow.entityName).toBe("Front Door OR");
    expect(geoRow.entityId).toMatch(/^lock\.front_door_or_/);
    expect(geoRow.createdAt).toBeString();
    expect(geoRow.expiresAt).toBeString();
    expect(geoRow.expiresInSeconds).toBeGreaterThan(0);
    expect(geoRow.expiresInSeconds).toBeLessThanOrEqual(300);
    expect(geoRow.guestSlug).toBeUndefined();
    expect(geoRow.ip).toBeUndefined();
    expect(geoRow.userAgent).toBeUndefined();
    expect(geoRow.browser).toBeUndefined();
    expect(geoRow.geoLat).toBeUndefined();
    expect(geoRow.geoLng).toBeUndefined();
    expect(geoRow.hasGeo).toBeUndefined();
  });

  it("write scope adds ip + user-agent, and geo only when the access has geofencing", async () => {
    const res = await v1List("?status=pending", writeToken);
    const rows = await res.json();

    const geoRow = rows.find((r: any) => r.id === geoReqId);
    expect(geoRow.ip).toBe("203.0.113.7");
    expect(geoRow.userAgent).toBe(UA);
    expect(geoRow.browser === null || typeof geoRow.browser === "string").toBe(true);
    expect(geoRow.os).toBe("iOS");
    expect(geoRow.hasGeo).toBe(true);
    expect(geoRow.geoLat).toBeCloseTo(40.417);
    expect(geoRow.geoLng).toBeCloseTo(-3.704);
    expect(geoRow.geoAccuracy).toBe(12);
    expect(typeof geoRow.distanceM).toBe("number");

    const plainRow = rows.find((r: any) => r.id === plainReqId);
    expect(plainRow.ip).toBe("198.51.100.9");
    expect(plainRow.userAgent).toBe(UA);
    expect(plainRow.hasGeo).toBe(false);
    expect(plainRow.geoLat).toBeNull();
    expect(plainRow.geoLng).toBeNull();
    expect(plainRow.distanceM).toBeNull();

    // Stored coordinates on a non-geofenced access stay hidden (console gating).
    const legacyRow = rows.find((r: any) => r.id === legacyGeoReqId);
    expect(legacyRow.hasGeo).toBe(false);
    expect(legacyRow.geoLat).toBeNull();
    expect(legacyRow.geoLng).toBeNull();
  });

  it("status filter + pagination work; invalid status is 400; unauthenticated is 401", async () => {
    await db.denyOpenRequest(plainReqId, "console");
    const denied = await jsonOf(await v1List("?status=denied", readToken));
    expect(denied.status).toBe(200);
    expect(denied.body.some((r: any) => r.id === plainReqId)).toBe(true);
    expect(denied.body.every((r: any) => r.status === "denied")).toBe(true);

    const page1 = await v1List("?status=pending&limit=1&offset=0", readToken);
    const page1Rows = await page1.json();
    expect(page1Rows).toHaveLength(1);
    const total = Number(page1.headers.get("X-Total-Count"));
    expect(total).toBeGreaterThanOrEqual(2);
    const page2 = await v1List(`?status=pending&limit=1&offset=1`, readToken);
    const page2Rows = await page2.json();
    expect(page2Rows).toHaveLength(1);
    expect(page2Rows[0].id).not.toBe(page1Rows[0].id);

    const bad = await jsonOf(await v1List("?status=bogus", readToken));
    expect(bad.status).toBe(400);
    expect(bad.body.code).toBe("invalid_body");

    const { GET } = await import("@/web/pages/api/v1/open-requests");
    const unauth = await jsonOf((await GET({ request: new Request("http://x/api/v1/open-requests") } as any)) as Response);
    expect(unauth.status).toBe(401);

    // Deliberate policy: this surface exposes no mutating verbs at all.
    const mod = (await import("@/web/pages/api/v1/open-requests")) as any;
    expect(mod.POST).toBeUndefined();
    expect(mod.PUT).toBeUndefined();
    expect(mod.PATCH).toBeUndefined();
    expect(mod.DELETE).toBeUndefined();
  });

  it("MCP list_open_requests mirrors the v1 redaction for both scopes", async () => {
    const list = await rpc({ jsonrpc: "2.0", id: 41, method: "tools/list", params: {} }, readToken);
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).toContain("list_open_requests");
    expect(names).not.toContain("approve_open_request");
    expect(names).not.toContain("deny_open_request");

    const call = (id: number, token: string) =>
      rpc({ jsonrpc: "2.0", id, method: "tools/call", params: { name: "list_open_requests", arguments: { status: "pending" } } }, token);

    const readRes = await call(42, readToken);
    expect(readRes.status).toBe(200);
    const readPayload = toolText(readRes.body);
    expect(readPayload.total).toBeGreaterThanOrEqual(2);
    const readGeo = readPayload.requests.find((r: any) => r.id === geoReqId);
    expect(readGeo.guestName).toBe("Geo Requester");
    expect(readGeo.ip).toBeUndefined();
    expect(readGeo.userAgent).toBeUndefined();
    expect(readGeo.geoLat).toBeUndefined();
    expect(readGeo.guestSlug).toBeUndefined();

    const writeRes = await call(43, writeToken);
    const writePayload = toolText(writeRes.body);
    const writeGeo = writePayload.requests.find((r: any) => r.id === geoReqId);
    expect(writeGeo.ip).toBe("203.0.113.7");
    expect(writeGeo.userAgent).toBe(UA);
    expect(writeGeo.geoLat).toBeCloseTo(40.417);
    const writeLegacy = writePayload.requests.find((r: any) => r.id === legacyGeoReqId);
    expect(writeLegacy.geoLat).toBeNull();
  });
});
