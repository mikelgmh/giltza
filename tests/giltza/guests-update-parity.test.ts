import { describe, it, expect, beforeAll, afterAll, afterEach, jest } from "bun:test";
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

describe("guest update parity: console PUT vs v1 PUT vs MCP update_guest (Phase 1B)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let writeTokenId: number;

  async function consolePut(slug: string, body: unknown) {
    const { PUT } = await import("@/web/pages/api/giltza/guests/[slug]");
    return jsonOf((await PUT({
      request: new Request(`http://localhost/api/giltza/guests/${slug}`, {
        method: "PUT",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      cookies,
      params: { slug },
    } as any)) as Response);
  }

  async function v1Put(slug: string, body: unknown, token: string = writeToken) {
    const { PUT } = await import("@/web/pages/api/v1/guests/[slug]");
    return jsonOf((await PUT({
      request: new Request(`http://x/api/v1/guests/${slug}`, {
        method: "PUT",
        headers: { Authorization: `Bearer ${token}`, "Content-Type": "application/json" },
        body: JSON.stringify(body),
      }),
      params: { slug },
    } as any)) as Response);
  }

  async function rpc(body: unknown, token?: string) {
    const { POST } = await import("@/web/pages/mcp");
    const request = new Request("http://localhost/mcp", {
      method: "POST",
      headers: {
        "Content-Type": "application/json",
        Accept: "application/json, text/event-stream",
        ...(token ? { Authorization: `Bearer ${token}` } : {}),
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
    cookies = await adminCookies();
    readToken = (await db.createApiToken("Parity read", "read")).token;
    const w = await db.createApiToken("Parity write", "write");
    writeToken = w.token;
    writeTokenId = w.id;
  });

  // A test may freeze the clock (jest.setSystemTime below); always hand the
  // real clock back so later tests in this file see wall time again.
  afterEach(() => {
    jest.useRealTimers();
  });

  it("same valid body updates identically via console PUT and v1 PUT (incl. geo + schedule with custom preset)", async () => {
    // `valid` is isGuestAccessValid(guest) at the real wall clock, and the
    // fixture schedule is daily 09:00-18:00 — so outside that window the
    // flag is legitimately false. Freeze at local noon (inside the window,
    // before the 2030 expiry) so the `valid === true` expectation below is
    // hour/timezone independent. Local noon has getHours() === 12 in any TZ.
    jest.setSystemTime(new Date("2026-06-15T12:00:00"));
    const guest = await db.createGuest({ name: "Parity Valid" });
    const door = await db.createEntity("Parity Door", `lock.parity_door_${Date.now()}_${Math.floor(Math.random() * 1e6)}`, "lock", "open");
    const body = {
      name: "Parity Updated",
      relation: "Vecina",
      expiryPreset: "custom",
      expiresAt: "2030-12-24 18:00:00",
      schedule: { mode: "daily", startTime: "09:00", endTime: "18:00" },
      entityIds: [door.id],
      geoLat: 40.4168,
      geoLng: -3.7038,
      geoRadiusM: 300,
    };

    const viaConsole = await consolePut(guest.slug, body);
    expect(viaConsole.status).toBe(200);
    expect(viaConsole.body.geoLat).toBeCloseTo(40.4168);
    expect(viaConsole.body.schedule).toMatchObject({ mode: "daily" });
    expect(viaConsole.body.entities.map((e: any) => e.id)).toEqual([door.id]);

    const guest2 = await db.createGuest({ name: "Parity Valid 2" });
    const viaV1 = await v1Put(guest2.slug, { ...body, name: "Parity Updated" });
    expect(viaV1.status).toBe(200);
    expect(viaV1.body.geoLat).toBeCloseTo(40.4168);
    expect(viaV1.body.geoLng).toBeCloseTo(-3.7038);
    expect(viaV1.body.schedule).toMatchObject({ mode: "daily" });
    expect(viaV1.body.entities.map((e: any) => e.id)).toEqual([door.id]);
    expect(viaV1.body.name).toBe("Parity Updated");
    expect(viaV1.body.relation).toBe("Vecina");
    // Parity: both surfaces report the same `valid`, and at the frozen
    // local noon it is true (this also matches isGuestAccessValid itself).
    expect(viaConsole.body.valid).toBe(true);
    expect(viaV1.body.valid).toBe(viaConsole.body.valid);
    expect(viaV1.body.valid).toBe(true);
    expect(db.isGuestAccessValid(viaV1.body)).toBe(true);
  });

  it("preserves the console schedule quirk on both surfaces (schedule only stored with custom preset)", async () => {
    const guest = await db.createGuest({ name: "Parity Sched Quirk" });
    const sched = { mode: "daily", startTime: "09:00", endTime: "18:00" };
    // No custom preset: schedule is validated but stored as null (Phase 1
    // preserves the console PUT behaviour exactly; flagged for Phase 4).
    const viaV1 = await v1Put(guest.slug, { schedule: sched });
    expect(viaV1.status).toBe(200);
    expect(viaV1.body.schedule).toBeNull();

    const viaConsole = await consolePut(guest.slug, { schedule: sched });
    expect(viaConsole.status).toBe(200);
    expect(viaConsole.body.schedule).toBeNull();
  });

  it("invalid bodies give identical status/code on both surfaces", async () => {
    const guest = await db.createGuest({ name: "Parity Invalid" });
    const cases: Array<[string, unknown, string]> = [
      ["geo out of range", { geoLat: 999, geoLng: 0, geoRadiusM: 100 }, "invalid_body"],
      ["partial geo", { geoLat: 40.4 }, "invalid_body"],
      ["invalid schedule", { expiryPreset: "custom", expiresAt: "2030-12-24 18:00:00", schedule: { mode: "daily", startTime: "25:00", endTime: "18:00" } }, "invalid_schedule"],
      ["weak multi password", { allowMultiDevice: true, password: "weak" }, "weak_password"],
      ["multi without password", { allowMultiDevice: true }, "weak_password"],
      ["notify over cap", { requireApproval: true, approvalNotifyServices: Array.from({ length: 11 }, (_, i) => `notify/mobile_app_${i}`) }, "invalid_body"],
      ["empty name", { name: "   " }, "invalid_body"],
      ["nothing to update", {}, "invalid_body"],
      ["bad preset", { expiryPreset: "forever" }, "invalid_body"],
    ];
    for (const [label, body, code] of cases) {
      const c = await consolePut(guest.slug, body);
      expect(c.status, `console ${label}`).toBe(400);
      expect(c.body.code, `console ${label}`).toBe(code);
      const v = await v1Put(guest.slug, body);
      expect(v.status, `v1 ${label}`).toBe(400);
      expect(v.body.code, `v1 ${label}`).toBe(code);
      expect(v.body.error, `v1 ${label}`).toBe(c.body.error);
    }
    // Nothing was stored by the rejected updates.
    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.name).toBe("Parity Invalid");
    expect(stored.allowMultiDevice).toBeFalsy();
  });

  it("unknown slug gives 404 guest_not_found on both surfaces; a slug field in the body is ignored", async () => {
    const cMiss = await consolePut("no-existe-0000", { name: "Nadie" });
    expect(cMiss.status).toBe(404);
    expect(cMiss.body.code).toBe("guest_not_found");
    const vMiss = await v1Put("no-existe-0000", { name: "Nadie" });
    expect(vMiss.status).toBe(404);
    expect(vMiss.body.code).toBe("guest_not_found");

    const guest = await db.createGuest({ name: "Slug Ignored" });
    const res = await v1Put(guest.slug, { slug: "otro-slug-completamente-distinto", name: "Slug Still Ignored" });
    expect(res.status).toBe(200);
    expect(res.body.slug).toBe(guest.slug);
    expect(res.body.name).toBe("Slug Still Ignored");
    expect(await db.getGuestBySlug("otro-slug-completamente-distinto")).toBeNull();

    const onlySlug = await v1Put(guest.slug, { slug: "otro-slug-completamente-distinto" });
    expect(onlySlug.status).toBe(400);
    expect(onlySlug.body.code).toBe("invalid_body");
  });

  it("read-scope token gets 403 forbidden_scope on v1 PUT", async () => {
    const guest = await db.createGuest({ name: "Parity Read Denied" });
    const res = await v1Put(guest.slug, { name: "Nope" }, readToken);
    expect(res.status).toBe(403);
    expect(res.body.code).toBe("forbidden_scope");
    expect((await db.getGuestBySlug(guest.slug))!.name).toBe("Parity Read Denied");
  });

  it("strong multi-device password via v1 PUT works and audits exactly one redacted guest.update per surface", async () => {
    const guest = await db.createGuest({ name: "Audit Update" });
    const password = "NuevaClaveFuerte3!";

    const viaConsole = await consolePut(guest.slug, { allowMultiDevice: true, password, name: "Audit Update Console" });
    expect(viaConsole.status).toBe(200);
    expect(viaConsole.body.hasPassword).toBe(true);

    const viaV1 = await v1Put(guest.slug, { name: "Audit Update V1", geoLat: 40.4168, geoLng: -3.7038, geoRadiusM: 150 });
    expect(viaV1.status).toBe(200);

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.update" }, 10, 0);
    expect(entries).toHaveLength(2);
    const consoleEntry = entries.find((e) => e.actorKind === "admin_session");
    const v1Entry = entries.find((e) => e.actorKind === "api_token");
    expect(consoleEntry).toBeTruthy();
    expect(consoleEntry!.details).toMatchObject({
      name: { before: "Audit Update", after: "Audit Update Console" },
      hasPassword: { before: false, after: true },
    });
    expect(v1Entry).toBeTruthy();
    expect(v1Entry!.actorId).toBe(String(writeTokenId));
    expect(v1Entry!.actorScope).toBe("write");
    expect(v1Entry!.details).toMatchObject({
      name: { before: "Audit Update Console", after: "Audit Update V1" },
      geo: { before: "off", after: "on", geoRadiusM: { before: null, after: 150 } },
    });
    const serialized = JSON.stringify(entries);
    expect(serialized).not.toContain(password);
    expect(serialized).not.toContain("scrypt$");
    expect(serialized).not.toContain("40.4168");
    expect(serialized).not.toContain("-3.7038");
  });

  it("PATCH set-active returns the enriched guest shape (valid + entities)", async () => {
    const door = await db.createEntity("Patch Door", `lock.patch_door_${Date.now()}_${Math.floor(Math.random() * 1e6)}`, "lock", "open");
    const guest = await db.createGuest({ name: "Patch Enriched" });
    await db.grantGuestEntity(guest.slug, door.id);
    const { PATCH } = await import("@/web/pages/api/v1/guests/[slug]");
    const res = await jsonOf((await PATCH({
      request: new Request(`http://x/api/v1/guests/${guest.slug}`, {
        method: "PATCH",
        headers: { Authorization: `Bearer ${writeToken}`, "Content-Type": "application/json" },
        body: JSON.stringify({ active: false }),
      }),
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(res.status).toBe(200);
    expect(res.body.active).toBeFalsy();
    expect(res.body.valid).toBe(false);
    expect(Array.isArray(res.body.entities)).toBe(true);
    expect(res.body.entities.map((e: any) => e.id)).toEqual([door.id]);
  });

  it("MCP update_guest: write-only visibility, read token rejected, geo nulls remove geofencing", async () => {
    const listCall = (id: number) => ({ jsonrpc: "2.0", id, method: "tools/list", params: {} });
    const readList = await rpc(listCall(31), readToken);
    const readNames = readList.body.result.tools.map((t: any) => t.name);
    expect(readNames).not.toContain("update_guest");
    const writeList = await rpc(listCall(32), writeToken);
    const writeNames = writeList.body.result.tools.map((t: any) => t.name);
    expect(writeNames).toContain("update_guest");

    const guest = await db.createGuest({ name: "MCP Update", geoLat: 40.4168, geoLng: -3.7038, geoRadiusM: 200 });
    const callUpdate = (args: unknown, token: string) =>
      rpc({ jsonrpc: "2.0", id: 33, method: "tools/call", params: { name: "update_guest", arguments: args } }, token);

    const denied = await callUpdate({ slug: guest.slug, name: "Nope" }, readToken);
    expect(denied.status === 403 || denied.body?.error || denied.body?.result?.isError).toBe(true);
    expect((await db.getGuestBySlug(guest.slug))!.name).toBe("MCP Update");

    const ok = await callUpdate(
      {
        slug: guest.slug,
        name: "MCP Updated",
        expiryPreset: "custom",
        expiresAt: "2030-12-24 18:00:00",
        schedule: { mode: "daily", startTime: "22:00", endTime: "06:00" },
        geoLat: null,
        geoLng: null,
        geoRadiusM: null,
      },
      writeToken,
    );
    expect(ok.status).toBe(200);
    expect(ok.body.result.isError).toBeUndefined();
    const updated = toolText(ok.body);
    expect(updated.name).toBe("MCP Updated");
    expect(updated.hasGeo).toBe(false);
    expect(updated.geoLat).toBeNull();
    expect(updated.schedule).toMatchObject({ mode: "daily", startTime: "22:00", endTime: "06:00" });
    const stored = (await db.getGuestBySlug(guest.slug))!;
    expect(stored.hasGeo).toBe(false);
    expect(stored.schedule).toMatchObject({ mode: "daily" });
    expect(db.isGuestAccessValid(stored, new Date("2026-12-24T23:00:00"))).toBe(true);
    expect(db.isGuestAccessValid(stored, new Date("2026-12-24T12:00:00"))).toBe(false);

    // Invalid schedule through the tool: shared-core invalid_schedule.
    const bad = await callUpdate(
      { slug: guest.slug, expiryPreset: "custom", expiresAt: "2030-12-24 18:00:00", schedule: { mode: "once", startDate: "2030-12-24", startTime: "18:00", endDate: "2030-12-24", endTime: "09:00" } },
      writeToken,
    );
    expect(bad.body?.result?.isError).toBe(true);
    expect(toolText(bad.body)?.code).toBe("invalid_schedule");

    // The successful MCP update was audited as an api_token guest.update.
    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.update", actorKind: "api_token" }, 10, 0);
    expect(entries.length).toBeGreaterThanOrEqual(1);
    expect(entries[0]!.actorId).toBe(String(writeTokenId));
  });
});
