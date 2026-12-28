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
  try {
    const db = await import("@/db");
    await db.deleteAllLocalAccounts();
  } catch {}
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

const STRONG = "TokenClave1!";
const DAY_MS = 24 * 60 * 60 * 1000;

function expiresInMs(iso: string | null): number {
  if (!iso) return NaN;
  return Date.parse(`${iso.replace(" ", "T")}Z`) - Date.now();
}

describe("api tokens (store + auth + v1 + admin routes)", () => {
  let db: typeof import("@/db");
  let cookies: Cookies;
  let writeToken: string;
  let readToken: string;
  let seededSlug: string;

  beforeAll(async () => {
    db = await import("@/db");
    await db.deleteAllLocalAccounts();
    await db.createLocalAccount("tokenadmin", STRONG);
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
    // T16: store-level minting defaults to a 90-day expiry at epoch 0.
    expect(created.expiresAt).toBeString();
    expect(expiresInMs(created.expiresAt)).toBeGreaterThan(89 * DAY_MS);
    expect(expiresInMs(created.expiresAt)).toBeLessThan(91 * DAY_MS);
    expect(created.tokenEpoch).toBe(0);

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
    // T16: a read token gets the read projection — no guest slug anywhere.
    expect(list.body.some((g: any) => g.slug === seededSlug)).toBe(false);
    expect(list.body.every((g: any) => g.slug === undefined && g.geoLat === undefined && g.geoLng === undefined)).toBe(true);
    expect(list.body.some((g: any) => g.name === "Token Seed")).toBe(true);

    const writeList = await jsonOf(
      (await listGuests({ request: new Request("http://x/api/v1/guests", { headers: bearer(writeToken) }) } as any)) as Response,
    );
    expect(writeList.status).toBe(200);
    // Write scope keeps the full payload (slug included).
    expect(writeList.body.some((g: any) => g.slug === seededSlug)).toBe(true);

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
    // T16: even in detail, a read token must not receive the slug credential.
    expect(single.body.slug).toBeUndefined();
    expect(single.body.name).toBe("Via API");

    const singleWrite = await jsonOf(
      (await getGuestV1({
        request: new Request(`http://x/api/v1/guests/${slug}`, { headers: bearer(writeToken) }),
        params: { slug },
      } as any)) as Response,
    );
    expect(singleWrite.status).toBe(200);
    expect(singleWrite.body.slug).toBe(slug);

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
          body: JSON.stringify({ name: "HA integration", scope: "write", currentPassword: STRONG }),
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

  it("T16 store: selectable expiry, expired rejection, legacy null expiry keeps working", async () => {
    const { authenticateApiToken } = await import("@/shared/api-auth");
    const auth = (token: string) =>
      authenticateApiToken(new Request("http://x/api/v1/guests", { headers: bearer(token) }), "read", "203.0.113.10");

    const week = await db.createApiToken("Unit week", "read", { expiresInDays: 7 });
    expect(expiresInMs(week.expiresAt)).toBeGreaterThan(6 * DAY_MS);
    expect(expiresInMs(week.expiresAt)).toBeLessThan(8 * DAY_MS);
    expect((await auth(week.token)).ok).toBe(true);

    const expired = await db.createApiToken("Unit expired", "read", { expiresAt: "2000-01-01 00:00:00" });
    const expiredRes = await auth(expired.token);
    expect(expiredRes.ok).toBe(false);
    if (!expiredRes.ok) {
      expect(expiredRes.response.status).toBe(401);
      expect((await expiredRes.response.clone().json()).code).toBe("token_expired");
    }

    // Legacy choice: pre-T16 rows have expires_at NULL and keep working
    // until revoked (only reachable at store level, never via the route).
    const legacy = await db.createApiToken("Unit legacy", "read", { expiresAt: null });
    expect(legacy.expiresAt).toBeNull();
    expect((await auth(legacy.token)).ok).toBe(true);
  });

  it("T16 projection: read tokens never see slug/exact geo in v1; write and console do", async () => {
    const { GET: listGuests } = await import("@/web/pages/api/v1/guests");
    const { GET: getGuestV1 } = await import("@/web/pages/api/v1/guests/[slug]");
    const geoGuest = await db.createGuest({
      name: "Geo Guest",
      relation: "Visita",
      geoLat: 40.4168,
      geoLng: -3.7038,
      geoRadiusM: 250,
    });

    const readList = await jsonOf(
      (await listGuests({ request: new Request("http://x/api/v1/guests", { headers: bearer(readToken) }) } as any)) as Response,
    );
    const readRow = readList.body.find((g: any) => g.name === "Geo Guest");
    expect(readRow).toBeTruthy();
    expect(readRow.slug).toBeUndefined();
    expect(readRow.geoLat).toBeUndefined();
    expect(readRow.geoLng).toBeUndefined();
    // Radius/hasGeo are not a location and stay available.
    expect(readRow.geoRadiusM).toBe(250);
    expect(readRow.hasGeo).toBe(true);

    const writeList = await jsonOf(
      (await listGuests({ request: new Request("http://x/api/v1/guests", { headers: bearer(writeToken) }) } as any)) as Response,
    );
    const writeRow = writeList.body.find((g: any) => g.name === "Geo Guest");
    expect(writeRow.slug).toBe(geoGuest.slug);
    expect(writeRow.geoLat).toBeCloseTo(40.4168);
    expect(writeRow.geoLng).toBeCloseTo(-3.7038);

    const readSingle = await jsonOf(
      (await getGuestV1({
        request: new Request(`http://x/api/v1/guests/${geoGuest.slug}`, { headers: bearer(readToken) }),
        params: { slug: geoGuest.slug },
      } as any)) as Response,
    );
    expect(readSingle.status).toBe(200);
    expect(readSingle.body.slug).toBeUndefined();
    expect(readSingle.body.geoLat).toBeUndefined();
    expect(readSingle.body.geoLng).toBeUndefined();

    const writeSingle = await jsonOf(
      (await getGuestV1({
        request: new Request(`http://x/api/v1/guests/${geoGuest.slug}`, { headers: bearer(writeToken) }),
        params: { slug: geoGuest.slug },
      } as any)) as Response,
    );
    expect(writeSingle.body.slug).toBe(geoGuest.slug);
    expect(writeSingle.body.geoLat).toBeCloseTo(40.4168);

    // The internal console surface (default full view) is unchanged.
    const { listGuestsWithMeta } = await import("@/shared/guest-api");
    const consoleRow = (await listGuestsWithMeta()).find((g) => g?.name === "Geo Guest");
    expect(consoleRow?.slug).toBe(geoGuest.slug);
    expect(consoleRow?.geoLat).toBeCloseTo(40.4168);
  });

  it("T16 admin minting: write step-up (password) enforced, read exempt, expiry selectable", async () => {
    const { POST: createToken } = await import("@/web/pages/api/giltza/tokens");
    const mk = (body: unknown, ip: string) =>
      createToken({
        request: new Request("http://x/api/giltza/tokens", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        cookies,
        clientAddress: ip,
      } as any);

    // No step-up at all -> 400 like passkey registration / OIDC linking.
    const noStepUp = await jsonOf((await mk({ name: "Step-up missing", scope: "write" }, "203.0.113.21")) as Response);
    expect(noStepUp.status).toBe(400);
    expect(noStepUp.body.code).toBe("invalid_body");
    expect(noStepUp.body.field).toBe("currentPassword");

    // Wrong password -> 401 invalid_current_password.
    const wrong = await jsonOf(
      (await mk({ name: "Step-up wrong", scope: "write", currentPassword: "WrongPass1!" }, "203.0.113.22")) as Response,
    );
    expect(wrong.status).toBe(401);
    expect(wrong.body.code).toBe("invalid_current_password");

    // Bogus passkey assertion -> 403 passkey_invalid (credential unknown).
    const bogusPasskey = await jsonOf(
      (await mk(
        { name: "Step-up passkey", scope: "write", ceremonyId: "ceremony-1234", response: { id: "nope", type: "public-key", response: {} } },
        "203.0.113.23",
      )) as Response,
    );
    expect(bogusPasskey.status).toBe(403);
    expect(bogusPasskey.body.code).toBe("passkey_invalid");

    // Correct password -> minted, default 90-day expiry, one-time reveal.
    const ok = await jsonOf(
      (await mk({ name: "Stepped up", scope: "write", currentPassword: STRONG }, "203.0.113.24")) as Response,
    );
    expect(ok.status).toBe(201);
    expect(ok.body.token.startsWith("gz_")).toBe(true);
    expect(expiresInMs(ok.body.expiresAt)).toBeGreaterThan(89 * DAY_MS);
    expect(expiresInMs(ok.body.expiresAt)).toBeLessThan(91 * DAY_MS);

    // Selectable lifetime.
    const week = await jsonOf(
      (await mk({ name: "Stepped up week", scope: "write", currentPassword: STRONG, expiresInDays: 7 }, "203.0.113.25")) as Response,
    );
    expect(week.status).toBe(201);
    expect(expiresInMs(week.body.expiresAt)).toBeGreaterThan(6 * DAY_MS);
    expect(expiresInMs(week.body.expiresAt)).toBeLessThan(8 * DAY_MS);

    // Invalid expiry selections are rejected before minting.
    const badDays = await jsonOf(
      (await mk({ name: "Bad days", scope: "read", expiresInDays: 0 }, "203.0.113.26")) as Response,
    );
    expect(badDays.status).toBe(400);
    expect(badDays.body.field).toBe("expiresInDays");

    const pastExpiry = await jsonOf(
      (await mk({ name: "Past expiry", scope: "read", expiresAt: "2000-01-01 00:00:00" }, "203.0.113.27")) as Response,
    );
    expect(pastExpiry.status).toBe(400);
    expect(pastExpiry.body.field).toBe("expiresAt");

    // Read scope needs no step-up, but still gets an expiry by default.
    const readMint = await jsonOf((await mk({ name: "Read no step-up", scope: "read" }, "203.0.113.28")) as Response);
    expect(readMint.status).toBe(201);
    expect(readMint.body.expiresAt).toBeString();
  });

  it("T16 rate limiting: per-IP auth failures and per-token requests return 429 rate_limited", async () => {
    const { authenticateApiToken } = await import("@/shared/api-auth");
    const ip = "203.0.113.77";
    const badReq = () => new Request("http://x/api/v1/guests", { headers: bearer("gz_wrong") });

    // 30 failures / 10 min per IP are allowed through as 401s...
    for (let i = 0; i < 30; i++) {
      const res = await authenticateApiToken(badReq(), "read", ip);
      expect(res.ok).toBe(false);
      if (!res.ok) expect(res.response.status).toBe(401);
    }
    // ...the 31st is braked with the login-style 429 shape.
    const blocked = await authenticateApiToken(badReq(), "read", ip);
    expect(blocked.ok).toBe(false);
    if (!blocked.ok) {
      expect(blocked.response.status).toBe(429);
      const body = await blocked.response.clone().json();
      expect(body.code).toBe("rate_limited");
      expect(typeof body.retryAfter).toBe("number");
    }

    // A different IP is unaffected by the throttled bucket.
    const otherIp = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer(readToken) }),
      "read",
      "203.0.113.78",
    );
    expect(otherIp.ok).toBe(true);

    // Per-token request budget: 300 authorized requests / minute.
    const fresh = await db.createApiToken("Unit rate-limit token", "read");
    for (let i = 0; i < 300; i++) {
      const res = await authenticateApiToken(
        new Request("http://x/api/v1/guests", { headers: bearer(fresh.token) }),
        "read",
        "203.0.113.79",
      );
      expect(res.ok).toBe(true);
    }
    const tokenBlocked = await authenticateApiToken(
      new Request("http://x/api/v1/guests", { headers: bearer(fresh.token) }),
      "read",
      "203.0.113.79",
    );
    expect(tokenBlocked.ok).toBe(false);
    if (!tokenBlocked.ok) {
      expect(tokenBlocked.response.status).toBe(429);
      expect((await tokenBlocked.response.clone().json()).code).toBe("rate_limited");
    }
  });

  // LAST: changing the password bumps the token epoch, revokes the
  // presented session and kills every token minted before the change.
  it("T16 epoch: admin password change invalidates previously minted tokens", async () => {
    const { authenticateApiToken } = await import("@/shared/api-auth");
    const ip = "203.0.113.90";
    const auth = (token: string) =>
      authenticateApiToken(new Request("http://x/api/v1/guests", { headers: bearer(token) }), "read", ip);

    const before = await db.createApiToken("Pre-change token", "read");
    expect((await auth(before.token)).ok).toBe(true);

    const { POST: changePassword } = await import("@/web/pages/api/giltza/auth/change-password");
    const changed = await jsonOf(
      (await changePassword({
        request: new Request("http://x/api/giltza/auth/change-password", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ currentPassword: STRONG, newPassword: "NuevaClave2!", confirmPassword: "NuevaClave2!" }),
        }),
        cookies,
        clientAddress: ip,
      } as any)) as Response,
    );
    expect(changed.status).toBe(200);

    const afterOld = await auth(before.token);
    expect(afterOld.ok).toBe(false);
    if (!afterOld.ok) {
      expect(afterOld.response.status).toBe(401);
      expect((await afterOld.response.clone().json()).code).toBe("token_epoch_mismatch");
    }

    // Tokens minted after the change carry the new epoch and work.
    const mintedAfter = await db.createApiToken("Post-change token", "read");
    expect(mintedAfter.tokenEpoch).toBe(before.tokenEpoch + 1);
    expect((await auth(mintedAfter.token)).ok).toBe(true);
  });
});
