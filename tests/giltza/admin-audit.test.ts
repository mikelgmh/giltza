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

describe("admin audit log (Phase 1A)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let writeTokenRecord: Awaited<ReturnType<typeof db.createApiToken>>;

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
    writeTokenRecord = await db.createApiToken("Audit writer", "write");
  });

  it("sanitizeAuditDetails strips secrets and coarsens geo coordinates", async () => {
    const { sanitizeAuditDetails } = await import("@/db/admin-audit");
    const clean = sanitizeAuditDetails({
      password: "ClaveFuerte1!",
      passwordHash: "scrypt$16384$8$1$deadbeef$cafe",
      haToken: "gz_secret",
      nested: { token: "abc", pollTokenHash: "def", deviceHash: "123" },
      geoLat: 40.4168,
      geoLng: -3.7038,
      hasPassword: true,
      name: "Visible",
    }) as any;
    expect(clean.password).toBeUndefined();
    expect(clean.passwordHash).toBeUndefined();
    expect(clean.haToken).toBeUndefined();
    expect(clean.nested.token).toBeUndefined();
    expect(clean.nested.pollTokenHash).toBeUndefined();
    expect(clean.nested.deviceHash).toBeUndefined();
    expect(clean.hasPassword).toBe(true);
    expect(clean.geoLat).toBe(40.42);
    expect(clean.geoLng).toBe(-3.7);
    expect(JSON.stringify(clean)).not.toContain("scrypt$");
    expect(JSON.stringify(clean)).not.toContain("ClaveFuerte1!");
  });

  it("console create leaves exactly one redacted guest.create entry with the session actor", async () => {
    const { POST } = await import("@/web/pages/api/giltza/guests");
    const password = "ClaveFuerte1!";
    const res = await jsonOf((await POST({
      request: new Request("http://localhost/api/giltza/guests", {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({
          name: "Audit Via Console",
          allowMultiDevice: true,
          password,
          geoLat: 40.4168,
          geoLng: -3.7038,
          geoRadiusM: 200,
        }),
      }),
      cookies,
    } as any)) as Response);
    expect(res.status).toBe(201);
    const slug = res.body.slug as string;

    const entries = await db.listAdminAudit({ entityRef: slug, action: "guest.create" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("admin_session");
    expect(entries[0]!.entityKind).toBe("guest");
    const serialized = JSON.stringify(entries[0]);
    expect(serialized).not.toContain(password);
    expect(serialized).not.toContain("passwordHash");
    expect(serialized).not.toContain("scrypt$");
    expect(serialized).not.toContain("40.4168");
    expect(serialized).not.toContain("-3.7038");
    expect(entries[0]!.details).toMatchObject({ name: "Audit Via Console", hasGeo: true, geoRadiusM: 200, hasPassword: true });
  });

  it("console PATCH toggle audits guest.set_active with before/after", async () => {
    const guest = await db.createGuest({ name: "Audit Toggle" });
    const { PATCH } = await import("@/web/pages/api/giltza/guests/[slug]");
    const res = await jsonOf((await PATCH({
      request: new Request(`http://localhost/api/giltza/guests/${guest.slug}`, {
        method: "PATCH",
        headers: { "Content-Type": "application/json" },
        body: JSON.stringify({ active: false }),
      }),
      cookies,
      params: { slug: guest.slug },
    } as any)) as Response);
    expect(res.status).toBe(200);

    const entries = await db.listAdminAudit({ entityRef: guest.slug, action: "guest.set_active" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toEqual({ active: { before: true, after: false } });
  });

  it("v1 write-token create audits the api_token actor (id + label + scope, never the token)", async () => {
    const { POST } = await import("@/web/pages/api/v1/guests");
    const password = "ApiClaveFuerte2!";
    const res = await jsonOf((await POST({
      request: new Request("http://x/api/v1/guests", {
        method: "POST",
        headers: { Authorization: `Bearer ${writeTokenRecord.token}`, "Content-Type": "application/json" },
        body: JSON.stringify({ name: "Audit Via API", allowMultiDevice: true, password }),
      }),
    } as any)) as Response);
    expect(res.status).toBe(201);
    const slug = res.body.slug as string;

    const entries = await db.listAdminAudit({ entityRef: slug, action: "guest.create" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.actorKind).toBe("api_token");
    expect(entries[0]!.actorId).toBe(String(writeTokenRecord.id));
    expect(entries[0]!.actorLabel).toBe("Audit writer");
    expect(entries[0]!.actorScope).toBe("write");
    expect(JSON.stringify(entries[0])).not.toContain(writeTokenRecord.token);
    expect(JSON.stringify(entries[0])).not.toContain(password);
  });

  it("regenerate audits guest.regenerate_link against the new slug", async () => {
    const guest = await db.createGuest({ name: "Audit Regen" });
    const { regenerateGuest } = await import("@/shared/guest-api");
    const result = await regenerateGuest(guest.slug, { kind: "admin_session", id: "session", label: "session", scope: null, ip: null });
    expect(result.ok).toBe(true);
    const newSlug = (result as any).body.slug as string;
    expect(newSlug).not.toBe(guest.slug);

    const entries = await db.listAdminAudit({ entityRef: newSlug, action: "guest.regenerate_link" }, 10, 0);
    expect(entries).toHaveLength(1);
    expect(entries[0]!.details).toEqual({ previousSlug: guest.slug, newSlug });
  });

  it("console audit-log endpoint is admin-only, filterable and paginated", async () => {
    const { GET } = await import("@/web/pages/api/giltza/audit-log");
    const emptyCookies: Cookies = { get: () => undefined };
    const denied = await jsonOf((await GET({
      request: new Request("http://localhost/api/giltza/audit-log"),
      cookies: emptyCookies,
    } as any)) as Response);
    expect(denied.status).toBe(403);

    const all = (await GET({
      request: new Request("http://localhost/api/giltza/audit-log?action=guest.create&limit=2&offset=0"),
      cookies,
    } as any)) as Response;
    expect(all.status).toBe(200);
    const rows = await all.json();
    expect(Array.isArray(rows)).toBe(true);
    expect(rows.length).toBeLessThanOrEqual(2);
    expect(rows.every((r: any) => r.action === "guest.create")).toBe(true);
    expect(Number(all.headers.get("X-Total-Count"))).toBeGreaterThanOrEqual(2);

    const byActor = (await GET({
      request: new Request(`http://localhost/api/giltza/audit-log?actorKind=api_token&actorId=${writeTokenRecord.id}`),
      cookies,
    } as any)) as Response;
    const actorRows = await byActor.json();
    expect(actorRows.length).toBeGreaterThanOrEqual(1);
    expect(actorRows.every((r: any) => r.actorKind === "api_token" && r.actorId === String(writeTokenRecord.id))).toBe(true);
    // Details are returned parsed (objects), not raw JSON strings.
    expect(typeof actorRows[0].details).toBe("object");
  });
});
