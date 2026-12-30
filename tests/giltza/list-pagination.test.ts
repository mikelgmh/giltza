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
  return { status: res.status, body: parsed, headers: res.headers };
}

const uniq = () => `${Date.now()}_${Math.floor(Math.random() * 1e6)}`;

describe("list pagination/filtering: guests + devices, v1 + MCP (Phase 4A)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let readToken: string;
  let writeToken: string;
  let seeded: { slug: string; name: string }[] = [];
  let prefix = "";

  async function v1Guests(query: string, token: string = writeToken) {
    const { GET } = await import("@/web/pages/api/v1/guests");
    return GET({
      request: new Request(`http://x/api/v1/guests${query}`, { headers: { Authorization: `Bearer ${token}` } }),
    } as any) as Promise<Response>;
  }

  async function v1Devices(query: string, token: string = writeToken) {
    const { GET } = await import("@/web/pages/api/v1/devices");
    return GET({
      request: new Request(`http://x/api/v1/devices${query}`, { headers: { Authorization: `Bearer ${token}` } }),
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
    const { closeDb } = await import("@/db/connection");
    await closeDb().catch(() => {});
    for (const f of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      try { if (existsSync(f)) unlinkSync(f); } catch {}
    }
    db = await import("@/db");
    cookies = await adminCookies();
    readToken = (await db.createApiToken("Page read", "read")).token;
    writeToken = (await db.createApiToken("Page write", "write")).token;

    // Validation prefix so other suites' rows on a shared DB cannot leak in.
    const p = `Pg${uniq()}`;
    prefix = p;
    const mk = async (name: string, extra: Record<string, unknown> = {}) => {
      const g = await db.createGuest({ name: `${p} ${name}`, ...extra } as any);
      seeded.push({ slug: g.slug, name: g.name });
      return g;
    };
    await mk("Alpha"); // valid (permanent, active)
    await mk("Beta", { active: 0 }); // inactive, not expired
    await mk("Gamma", { expiresAt: "2020-01-01 00:00:00", expiresLabel: "En 24 horas", expiryPreset: "24h", active: 1 }); // expired but active
    await mk("Delta", { expiresAt: "2999-01-01 00:00:00", expiresLabel: "Permanente", expiryPreset: "permanent", active: 1 }); // valid far future
    // Slug-search leak probe: fragment only in the slug, never in the name.
    const leakSlug = `xqz9-${uniq()}-leakprobe`;
    const leak = await db.createGuest({ name: `${p} Zebra`, slug: leakSlug });
    seeded.push({ slug: leak.slug, name: leak.name });

    await db.createEntity(`${p} Front Door`, `lock.page_front_${uniq()}`, "lock", "open");
    await db.createEntity(`${p} Back Door`, `lock.page_back_${uniq()}`, "lock", "open");
    await db.createEntity(`${p} Garage`, `cover.page_garage_${uniq()}`, "cover", "open");
  });

  const onlySeeded = (rows: any[]) => rows.filter((r: any) => seeded.some((s) => s.slug === r.slug || s.name === r.name));

  it("unpaged v1 guests == legacy full array (and console default identical for write view)", async () => {
    const v1 = await jsonOf(await v1Guests("") );
    expect(v1.status).toBe(200);
    expect(Array.isArray(v1.body)).toBe(true);
    const mine = onlySeeded(v1.body);
    expect(mine).toHaveLength(5);

    const { GET } = await import("@/web/pages/api/giltza/guests");
    const consoleRes = await jsonOf((await GET({
      request: new Request("http://localhost/api/giltza/guests"),
      cookies,
    } as any)) as Response);
    expect(consoleRes.status).toBe(200);
    expect(onlySeeded(consoleRes.body)).toEqual(mine);
  });

  it("paging windows stitch back to the full list; total header correct", async () => {
    const all = onlySeeded((await jsonOf(await v1Guests(""))).body);
    const allIds = all.map((r: any) => r.slug);

    const page1 = await v1Guests(`?q=${prefix}&limit=2&offset=0`);
    const p1 = await page1.json();
    expect(Number(page1.headers.get("X-Total-Count"))).toBe(5);
    const page2 = await v1Guests(`?q=${prefix}&limit=2&offset=2`);
    const p2 = await page2.json();
    const page3 = await v1Guests(`?q=${prefix}&limit=2&offset=4`);
    const p3 = await page3.json();
    expect([...p1, ...p2, ...p3].map((r: any) => r.slug)).toEqual(allIds);

    const beyond = await jsonOf(await v1Guests(`?q=${prefix}&limit=2&offset=99`));
    expect(beyond.status).toBe(200);
    expect(beyond.body).toEqual([]);
    expect(Number(beyond.headers.get("X-Total-Count"))).toBe(5);
  });

  it("q matches name for both scopes; slug fragment matches only for write (no read leak)", async () => {
    const byName = await jsonOf(await v1Guests("?q=alpha", readToken));
    expect(onlySeeded(byName.body).map((r: any) => r.name)).toEqual([seeded[0]!.name]);
    expect(Number(byName.headers.get("X-Total-Count"))).toBe(1);

    const bySlugWrite = await jsonOf(await v1Guests("?q=leakprobe", writeToken));
    expect(onlySeeded(bySlugWrite.body)).toHaveLength(1);
    expect(Number(bySlugWrite.headers.get("X-Total-Count"))).toBe(1);

    const bySlugRead = await jsonOf(await v1Guests("?q=leakprobe", readToken));
    expect(onlySeeded(bySlugRead.body)).toHaveLength(0);
    expect(Number(bySlugRead.headers.get("X-Total-Count"))).toBe(0);
    expect(bySlugRead.body.every((r: any) => r.slug === undefined)).toBe(true);
  });

  it("active/valid filters incl. expired-but-active edge", async () => {
    const inactive = onlySeeded((await jsonOf(await v1Guests(`?q=${prefix}&active=false`))).body);
    expect(inactive.map((r: any) => r.name)).toEqual([seeded[1]!.name]);

    const active = onlySeeded((await jsonOf(await v1Guests(`?q=${prefix}&active=true`))).body);
    expect(active.map((r: any) => r.name).sort()).toEqual(
      [seeded[0]!.name, seeded[2]!.name, seeded[3]!.name, seeded[4]!.name].sort(),
    );

    const valid = onlySeeded((await jsonOf(await v1Guests(`?q=${prefix}&valid=true`))).body);
    expect(valid.map((r: any) => r.name).sort()).toEqual(
      [seeded[0]!.name, seeded[3]!.name, seeded[4]!.name].sort(),
    );

    // valid=false: inactive Beta AND expired-but-active Gamma.
    const invalid = onlySeeded((await jsonOf(await v1Guests(`?q=${prefix}&valid=false`))).body);
    expect(invalid.map((r: any) => r.name).sort()).toEqual([seeded[1]!.name, seeded[2]!.name].sort());

    const res = await v1Guests(`?q=${prefix}&valid=false`);
    expect(Number(res.headers.get("X-Total-Count"))).toBe(2);
  });

  it("invalid limit/offset/active/valid -> 400 invalid_body", async () => {
    for (const q of ["?limit=0", "?limit=101", "?limit=abc", "?limit=1.5", "?offset=-1", "?offset=abc", "?active=maybe", "?valid=yes"]) {
      const res = await jsonOf(await v1Guests(q));
      expect(res.status, q).toBe(400);
      expect(res.body.code, q).toBe("invalid_body");
    }
    const badDevice = await jsonOf(await v1Devices("?limit=0"));
    expect(badDevice.status).toBe(400);
    expect(badDevice.body.code).toBe("invalid_body");
  });

  it("devices: q over name/entity_id, paging stitches, active/valid ignored", async () => {
    const all = (await jsonOf(await v1Devices(""))).body as any[];
    const mine = all.filter((d: any) => d.name.startsWith("Pg") || d.entity_id.includes("page_"));
    expect(mine.length).toBeGreaterThanOrEqual(3);

    const byEntity = await jsonOf(await v1Devices("?q=page_front"));
    expect(byEntity.body).toHaveLength(1);
    expect(byEntity.body[0].name).toContain("Front Door");

    const byName = await jsonOf(await v1Devices("?q=garage"));
    expect(byName.body).toHaveLength(1);
    expect(byName.body[0].entity_id).toContain("page_garage");

    const page = await v1Devices(`?q=page_&limit=2&offset=0`);
    const pageRows = await page.json();
    expect(Number(page.headers.get("X-Total-Count"))).toBe(3);
    const page2 = await jsonOf(await v1Devices("?q=page_&limit=2&offset=2"));
    expect([...pageRows, ...page2.body].map((d: any) => d.id)).toEqual(mine.map((d: any) => d.id));

    // active/valid are inapplicable for devices and ignored (chosen semantics).
    const ignored = await jsonOf(await v1Devices("?active=false&valid=bogus"));
    expect(ignored.status).toBe(200);
    expect(Array.isArray(ignored.body)).toBe(true);
    expect(ignored.body.length).toBe(all.length);
  });

  it("MCP shape duality: legacy array unpaged, {rows,total,limit,offset} paged; approve sees neither tool", async () => {
    const legacy = await rpc({ jsonrpc: "2.0", id: 101, method: "tools/call", params: { name: "list_guests", arguments: {} } }, writeToken);
    const legacyBody = toolText(legacy.body);
    expect(Array.isArray(legacyBody)).toBe(true);
    expect(onlySeeded(legacyBody)).toHaveLength(5);

    const paged = await rpc(
      { jsonrpc: "2.0", id: 102, method: "tools/call", params: { name: "list_guests", arguments: { q: "alpha", limit: 10, offset: 0 } } },
      readToken,
    );
    const pagedBody = toolText(paged.body);
    expect(pagedBody.total).toBe(1);
    expect(pagedBody.limit).toBe(10);
    expect(pagedBody.offset).toBe(0);
    expect(pagedBody.rows).toHaveLength(1);
    expect(pagedBody.rows[0].slug).toBeUndefined();

    const slugLeak = await rpc(
      { jsonrpc: "2.0", id: 103, method: "tools/call", params: { name: "list_guests", arguments: { q: "leakprobe" } } },
      readToken,
    );
    expect(toolText(slugLeak.body).total).toBe(0);

    const devPaged = await rpc(
      { jsonrpc: "2.0", id: 104, method: "tools/call", params: { name: "list_devices", arguments: { q: "page_front" } } },
      readToken,
    );
    const devBody = toolText(devPaged.body);
    expect(devBody.total).toBe(1);
    expect(devBody.rows[0].entity_id).toContain("page_front");

    const devLegacy = await rpc({ jsonrpc: "2.0", id: 105, method: "tools/call", params: { name: "list_devices", arguments: {} } }, readToken);
    expect(Array.isArray(toolText(devLegacy.body))).toBe(true);

    const approveToken = (await db.createApiToken("Page approve", "approve")).token;
    const list = await rpc({ jsonrpc: "2.0", id: 106, method: "tools/list", params: {} }, approveToken);
    const names = list.body.result.tools.map((t: any) => t.name);
    expect(names).not.toContain("list_guests");
    expect(names).not.toContain("list_devices");
  });
});
