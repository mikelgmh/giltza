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

function bearer(token?: string): HeadersInit {
  return token ? { Authorization: `Bearer ${token}` } : {};
}

describe("api tokens (store + auth + v1 + admin routes)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let writeToken: string;
  let readToken: string;
  let seededSlug: string;

  beforeAll(async () => {
    db = await import("@/db");
    cookies = await adminCookies();
    const guest = await db.createGuest({ name: "Token Seed", relation: "Visita" });
    seededSlug = guest.slug;
  });

  it("creates tokens with gz_ prefix, storing only the hash", async () => {
    const created = await db.createApiToken("Unit write", "write");
    writeToken = created.token;
    expect(created.token.startsWith("gz_")).toBe(true);
    expect(created.prefix).toBe(created.token.slice(0, 12));
    expect(created.tokenHash).toBeUndefined();
    expect(created.scope).toBe("write");

    const { hashApiToken, findApiTokenByHash } = await import("@/db/api-tokens");
    const found = await findApiTokenByHash(hashApiToken(created.token));
    expect(found?.id).toBe(created.id);
    expect(found?.name).toBe("Unit write");
    expect(await findApiTokenByHash(hashApiToken("gz_nope"))).toBeNull();
  });

  it("stamps last-used on demand", async () => {
    const created = await db.createApiToken("Unit touch", "read");
    const { hashApiToken, findApiTokenByHash, touchApiToken } = await import("@/db/api-tokens");
    await touchApiToken(created.id, "2030-01-01 00:00:00");
    const found = await findApiTokenByHash(hashApiToken(created.token));
    expect(found?.lastUsedAt).toBe("2030-01-01 00:00:00");
    await db.revokeApiToken(created.id);
  });

  it("authenticates Bearer tokens with scope checks", async () => {
    const { authenticateApiToken } = await import("@/shared/api-auth");
    readToken = (await db.createApiToken("Unit read", "read")).token;

    const missing = await authenticateApiToken(new Request("http://x/api/v1/guests"), "read");
    expect(missing.ok).toBe(false);
    if (!missing.ok) {
      expect(missing.response.status).toBe(401);
      expect((await missing.response.clone().json()).code).toBe("token_missing");
    }

    const wrong = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer("gz_wrong") }),
      "read",
    );
    expect(wrong.ok).toBe(false);
    if (!wrong.ok) expect(wrong.response.status).toBe(401);

    const readOnWrite = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { method: "POST", headers: bearer(readToken) }),
      "write",
    );
    expect(readOnWrite.ok).toBe(false);
    if (!readOnWrite.ok) {
      expect(readOnWrite.response.status).toBe(403);
      expect((await readOnWrite.response.clone().json()).code).toBe("forbidden_scope");
    }

    const okWrite = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer(writeToken) }),
      "write",
    );
    expect(okWrite.ok).toBe(true);
  });

  it("revokes softly: auth fails with token_revoked afterwards", async () => {
    const created = await db.createApiToken("Unit revoke", "write");
    expect(await db.revokeApiToken(created.id)).toBe(true);
    // Idempotent at the store level: second revoke reports false.
    expect(await db.revokeApiToken(created.id)).toBe(false);
    expect(await db.revokeApiToken(999999)).toBe(false);

    const { authenticateApiToken } = await import("@/shared/api-auth");
    const res = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer(created.token) }),
      "read",
    );
    expect(res.ok).toBe(false);
    if (!res.ok) {
      expect(res.response.status).toBe(401);
      expect((await res.response.clone().json()).code).toBe("token_revoked");
    }
  });

  it("v1 guests: read list, write create/patch/regenerate, scope enforcement", async () => {
    const { GET: listGuests, POST: createGuestV1 } = await import("@/web/pages/api/v1/guests");
    const { GET: getGuestV1, PATCH: patchGuestV1 } = await import("@/web/pages/api/v1/guests/[slug]");
    const { POST: regenerateV1 } = await import("@/web/pages/api/v1/guests/[slug]/regenerate");

    const noAuth = await jsonOf((await listGuests({ request: new Request("http://x/api/v1/guests") } as any)) as Response);
    expect(noAuth.status).toBe(401);
    expect(noAuth.body.code).toBe("token_missing");

    const list = await jsonOf(
      (await listGuests({ request: new Request("http://x/api/v1/guests", { headers: bearer(readToken) }) } as any)) as Response,
    );
    expect(list.status).toBe(200);
    expect(Array.isArray(list.body)).toBe(true);
    expect(list.body.some((g: any) => g.slug === seededSlug)).toBe(true);

    const readPost = await jsonOf(
      (await createGuestV1({
        request: new Request("http://x/api/v1/guests", {
          method: "POST",
          headers: { ...bearer(readToken), "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Should Fail" }),
        }),
      } as any)) as Response,
    );
    expect(readPost.status).toBe(403);
    expect(readPost.body.code).toBe("forbidden_scope");

    const created = await jsonOf(
      (await createGuestV1({
        request: new Request("http://x/api/v1/guests", {
          method: "POST",
          headers: { ...bearer(writeToken), "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Via API", relation: "Familia" }),
        }),
      } as any)) as Response,
    );
    expect(created.status).toBe(201);
    expect(created.body.name).toBe("Via API");
    expect(created.body.slug).toBeString();
    const slug = created.body.slug as string;

    const single = await jsonOf(
      (await getGuestV1({
        request: new Request(`http://x/api/v1/guests/${slug}`, { headers: bearer(readToken) }),
        params: { slug },
      } as any)) as Response,
    );
    expect(single.status).toBe(200);
    expect(single.body.slug).toBe(slug);

    const missing = await jsonOf(
      (await getGuestV1({
        request: new Request("http://x/api/v1/guests/no-existe-0000", { headers: bearer(readToken) }),
        params: { slug: "no-existe-0000" },
      } as any)) as Response,
    );
    expect(missing.status).toBe(404);
    expect(missing.body.code).toBe("guest_not_found");

    const patched = await jsonOf(
      (await patchGuestV1({
        request: new Request(`http://x/api/v1/guests/${slug}`, {
          method: "PATCH",
          headers: { ...bearer(writeToken), "Content-Type": "application/json" },
          body: JSON.stringify({ active: false }),
        }),
        params: { slug },
      } as any)) as Response,
    );
    expect(patched.status).toBe(200);
    // SQLite stores booleans as 0/1 integers.
    expect(patched.body.active).toBeFalsy();
    expect((await db.getGuestBySlug(slug))?.active).toBeFalsy();

    const rotated = await jsonOf(
      (await regenerateV1({
        request: new Request(`http://x/api/v1/guests/${slug}/regenerate`, {
          method: "POST",
          headers: bearer(writeToken),
        }),
        params: { slug },
      } as any)) as Response,
    );
    expect(rotated.status).toBe(200);
    expect(rotated.body.slug).not.toBe(slug);
    expect(await db.getGuestBySlug(slug)).toBeNull();
  });

  it("v1 status + activity answer with a read token", async () => {
    const { GET: statusV1 } = await import("@/web/pages/api/v1/status");
    const { GET: activityV1 } = await import("@/web/pages/api/v1/activity");

    const status = await jsonOf(
      (await statusV1({ request: new Request("http://x/api/v1/status", { headers: bearer(readToken) }) } as any)) as Response,
    );
    expect(status.status).toBe(200);
    expect(status.body.counts.guests).toBeGreaterThanOrEqual(1);

    const activity = await jsonOf(
      (await activityV1({ request: new Request("http://x/api/v1/activity", { headers: bearer(readToken) }) } as any)) as Response,
    );
    expect(activity.status).toBe(200);
    expect(Array.isArray(activity.body)).toBe(true);
  });

  it("admin token routes: create returns plaintext once, list hides it, delete revokes", async () => {
    const { GET: listTokens, POST: createToken } = await import("@/web/pages/api/giltza/tokens");
    const { DELETE: deleteToken } = await import("@/web/pages/api/giltza/tokens/[id]");

    const created = await jsonOf(
      (await createToken({
        request: new Request("http://x/api/giltza/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "HA integration", scope: "write" }),
        }),
        cookies,
      } as any)) as Response,
    );
    expect(created.status).toBe(201);
    expect(created.body.token.startsWith("gz_")).toBe(true);
    expect(created.body.scope).toBe("write");

    const badScope = await jsonOf(
      (await createToken({
        request: new Request("http://x/api/giltza/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ name: "Bad", scope: "admin" }),
        }),
        cookies,
      } as any)) as Response,
    );
    expect(badScope.status).toBe(400);

    const list = await jsonOf(
      (await listTokens({ request: new Request("http://x/api/giltza/tokens"), cookies } as any)) as Response,
    );
    expect(list.status).toBe(200);
    const row = list.body.find((t: any) => t.id === created.body.id);
    expect(row).toBeTruthy();
    expect(row.token).toBeUndefined();
    expect(row.tokenHash).toBeUndefined();
    expect(row.prefix).toBe(created.body.prefix);

    const unknown = await jsonOf(
      (await deleteToken({
        request: new Request("http://x/api/giltza/tokens/999999", { method: "DELETE" }),
        cookies,
        params: { id: "999999" },
      } as any)) as Response,
    );
    expect(unknown.status).toBe(404);

    const del = await jsonOf(
      (await deleteToken({
        request: new Request(`http://x/api/giltza/tokens/${created.body.id}`, { method: "DELETE" }),
        cookies,
        params: { id: String(created.body.id) },
      } as any)) as Response,
    );
    expect(del.status).toBe(200);
    expect(del.body.success).toBe(true);

    const { authenticateApiToken } = await import("@/shared/api-auth");
    const after = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer(created.body.token) }),
      "read",
    );
    expect(after.ok).toBe(false);
  });
});
