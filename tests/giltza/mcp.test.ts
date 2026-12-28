import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file as the rest of the suite (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

if (existsSync(TEST_DB)) {
  try { unlinkSync(TEST_DB); } catch {}
}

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

const ACCEPT = "application/json, text/event-stream";

async function rpc(body: unknown, token?: string) {
  const { POST } = await import("@/web/pages/mcp");
  const request = new Request("http://localhost/mcp", {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      Accept: ACCEPT,
      ...(token ? { Authorization: `Bearer ${token}` } : {}),
    },
    body: body === null ? undefined : JSON.stringify(body),
  });
  const res = (await POST({ request } as any)) as Response;
  let parsed: any = null;
  const text = await res.text();
  try { parsed = JSON.parse(text); } catch {}
  return { status: res.status, body: parsed, text };
}

const initialize = {
  jsonrpc: "2.0",
  id: 1,
  method: "initialize",
  params: {
    protocolVersion: "2025-03-26",
    capabilities: {},
    clientInfo: { name: "giltza-test", version: "0" },
  },
};

function toolText(body: any): any {
  const raw = body?.result?.content?.[0]?.text;
  return raw ? JSON.parse(raw) : null;
}

describe("MCP endpoint (/api/mcp)", () => {
  let db: typeof import("@/db");
  let readToken: string;
  let writeToken: string;
  let slug: string;

  beforeAll(async () => {
    db = await import("@/db");
    readToken = (await db.createApiToken("MCP read", "read")).token;
    writeToken = (await db.createApiToken("MCP write", "write")).token;
    const guest = await db.createGuest({ name: "MCP Guest", relation: "Visita", geoLat: 40.4168, geoLng: -3.7038, geoRadiusM: 200 });
    slug = guest.slug;
  });

  it("rejects unauthenticated calls", async () => {
    const res = await rpc(initialize);
    expect(res.status).toBe(401);
    expect(res.body.code).toBe("token_missing");
  });

  it("initializes and reports the giltza server", async () => {
    const res = await rpc(initialize, readToken);
    expect(res.status).toBe(200);
    expect(res.body.result.serverInfo.name).toBe("giltza");
    expect(typeof res.body.result.protocolVersion).toBe("string");
  });

  it("accepts the initialized notification (202)", async () => {
    const res = await rpc({ jsonrpc: "2.0", method: "notifications/initialized" }, readToken);
    expect(res.status).toBe(202);
  });

  it("lists only read tools for a read token, plus write tools for a write token", async () => {
    const call = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list", params: {} });

    const read = await rpc(call(2), readToken);
    const readNames = read.body.result.tools.map((t: any) => t.name);
    expect(readNames).toContain("list_guests");
    expect(readNames).toContain("get_status");
    expect(readNames).not.toContain("set_guest_active");
    expect(readNames).not.toContain("create_guest");

    const write = await rpc(call(3), writeToken);
    const writeNames = write.body.result.tools.map((t: any) => t.name);
    expect(writeNames).toContain("set_guest_active");
    expect(writeNames).toContain("create_guest");
    expect(writeNames).toContain("regenerate_guest_link");
  });

  it("calls read tools: list_guests and get_status", async () => {
    const list = await rpc(
      { jsonrpc: "2.0", id: 4, method: "tools/call", params: { name: "list_guests", arguments: {} } },
      readToken,
    );
    expect(list.status).toBe(200);
    const guests = toolText(list.body);
    expect(Array.isArray(guests)).toBe(true);
    // T16: read-scope MCP payloads are projected (no slug / exact geo).
    expect(guests.some((g: any) => g.slug === slug)).toBe(false);
    expect(guests.every((g: any) => g.slug === undefined && g.geoLat === undefined && g.geoLng === undefined)).toBe(true);

    const writeList = await rpc(
      { jsonrpc: "2.0", id: 44, method: "tools/call", params: { name: "list_guests", arguments: {} } },
      writeToken,
    );
    const writeGuests = toolText(writeList.body);
    const writeRow = writeGuests.find((g: any) => g.name === "MCP Guest");
    expect(writeRow.slug).toBe(slug);
    expect(writeRow.geoLat).toBeCloseTo(40.4168);
    expect(writeRow.geoLng).toBeCloseTo(-3.7038);

    const readGet = await rpc(
      { jsonrpc: "2.0", id: 45, method: "tools/call", params: { name: "get_guest", arguments: { slug } } },
      readToken,
    );
    const readGuest = toolText(readGet.body);
    expect(readGuest.slug).toBeUndefined();
    expect(readGuest.geoLat).toBeUndefined();
    expect(readGuest.geoLng).toBeUndefined();

    const writeGet = await rpc(
      { jsonrpc: "2.0", id: 46, method: "tools/call", params: { name: "get_guest", arguments: { slug } } },
      writeToken,
    );
    const writeGuest = toolText(writeGet.body);
    expect(writeGuest.slug).toBe(slug);
    expect(writeGuest.geoLat).toBeCloseTo(40.4168);

    const status = await rpc(
      { jsonrpc: "2.0", id: 5, method: "tools/call", params: { name: "get_status", arguments: {} } },
      readToken,
    );
    expect(toolText(status.body).counts.guests).toBeGreaterThanOrEqual(1);
  });

  it("a read token cannot deactivate a guest (write tool invisible)", async () => {
    const res = await rpc(
      { jsonrpc: "2.0", id: 6, method: "tools/call", params: { name: "set_guest_active", arguments: { slug, active: false } } },
      readToken,
    );
    // Scope check fires first (403) or the tool is unknown to this server (isError/error).
    expect(res.status === 403 || res.body?.error || res.body?.result?.isError).toBe(true);
    expect((await db.getGuestBySlug(slug))?.active).toBeTruthy();
  });

  it("a write token can deactivate and reactivate a guest", async () => {
    const off = await rpc(
      { jsonrpc: "2.0", id: 7, method: "tools/call", params: { name: "set_guest_active", arguments: { slug, active: false } } },
      writeToken,
    );
    expect(off.status).toBe(200);
    expect(off.body.result.isError).toBeUndefined();
    expect((await db.getGuestBySlug(slug))?.active).toBeFalsy();

    const on = await rpc(
      { jsonrpc: "2.0", id: 8, method: "tools/call", params: { name: "set_guest_active", arguments: { slug, active: true } } },
      writeToken,
    );
    expect(on.status).toBe(200);
    expect((await db.getGuestBySlug(slug))?.active).toBeTruthy();
  });

  // T10: create_guest schedule is a structured schema (not a free-form
  // record). Structural violations fail SDK validation; cross-field rules
  // (once end-after-start, calendar dates, required days/times) fail in
  // the shared core with code invalid_schedule. Nothing invalid is stored.
  it("rejects invalid create_guest schedules and accepts a valid overnight one (T10)", async () => {
    const callCreate = (schedule: unknown) =>
      rpc(
        { jsonrpc: "2.0", id: 20, method: "tools/call", params: { name: "create_guest", arguments: { name: "MCP T10", schedule } } },
        writeToken,
      );
    const rawText = (body: any): string => body?.result?.content?.[0]?.text ?? "";
    const parsedText = (body: any): any => {
      try { return JSON.parse(rawText(body)); } catch { return null; }
    };

    // Schema-level rejections (mode enum, time format, days range).
    for (const schedule of [
      { mode: "sometimes", startTime: "09:00", endTime: "18:00" },
      { mode: "daily", startTime: "25:00", endTime: "18:00" },
      { mode: "custom", days: [7], startTime: "09:00", endTime: "18:00" },
      { mode: "custom", days: ["mon"], startTime: "09:00", endTime: "18:00" },
    ]) {
      const res = await callCreate(schedule);
      expect(res.body?.result?.isError, JSON.stringify(schedule)).toBe(true);
    }

    // Shared-validator rejections (cross-field rules) carry invalid_schedule.
    for (const schedule of [
      { mode: "once", startDate: "2030-12-24", startTime: "18:00", endDate: "2030-12-24", endTime: "09:00" },
      { mode: "once", startDate: "2026-02-30", startTime: "09:00", endTime: "18:00" },
      { mode: "custom", startTime: "09:00", endTime: "18:00" },
      { mode: "daily", startTime: "09:00" },
    ]) {
      const res = await callCreate(schedule);
      expect(res.body?.result?.isError, JSON.stringify(schedule)).toBe(true);
      expect(parsedText(res.body)?.code, JSON.stringify(schedule)).toBe("invalid_schedule");
    }

    const ok = await callCreate({ mode: "daily", startTime: "22:00", endTime: "06:00" });
    expect(ok.body?.result?.isError).toBeUndefined();
    const created = parsedText(ok.body);
    expect(created.schedule).toMatchObject({ mode: "daily", startTime: "22:00", endTime: "06:00" });
    const stored = (await db.getGuestBySlug(created.slug))!;
    expect(stored.schedule).toMatchObject({ mode: "daily", startTime: "22:00", endTime: "06:00" });
    expect(db.isGuestAccessValid(stored, new Date("2026-12-24T23:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(stored, new Date("2026-12-24T12:00:00"))).toBe(false);
  });

  it("answers ping", async () => {
    const res = await rpc({ jsonrpc: "2.0", id: 9, method: "ping", params: {} }, readToken);
    expect(res.status).toBe(200);
    expect(res.body.result).toEqual({});
  });
});
