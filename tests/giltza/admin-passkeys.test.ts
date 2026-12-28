import { describe, it, expect, beforeAll, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB harness as webauthn.test.ts (process-wide singleton connection).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const savedSupervisor = process.env.SUPERVISOR_TOKEN;
delete process.env.SUPERVISOR_TOKEN;
const savedDevAdmin = process.env.ALLOW_DEV_ADMIN;
delete process.env.ALLOW_DEV_ADMIN;

if (existsSync(TEST_DB)) {
  try {
    unlinkSync(TEST_DB);
  } catch {}
}

afterAll(async () => {
  if (savedSupervisor === undefined) delete process.env.SUPERVISOR_TOKEN;
  else process.env.SUPERVISOR_TOKEN = savedSupervisor;
  if (savedDevAdmin === undefined) delete process.env.ALLOW_DEV_ADMIN;
  else process.env.ALLOW_DEV_ADMIN = savedDevAdmin;
  try {
    const db = await import("@/db");
    for (const c of await db.listAdminCredentials()) await db.deleteAdminCredential(c.id);
    await db.deleteAllLocalAccounts();
  } catch {}
  const { closeDb } = await import("@/db/connection");
  await closeDb();
  try {
    for (const p of [TEST_DB, TEST_DB + "-wal", TEST_DB + "-shm"]) {
      if (existsSync(p)) unlinkSync(p);
    }
  } catch {}
});

const STRONG = "ClaveSegura1!";
const IP = "198.51.100.21";

type Cookies = { get: (name: string) => { value: string } | undefined };
const noCookies: Cookies = { get: () => undefined };
const cookiesWith = (session: string): Cookies => ({
  get: (name: string) => (name === "session" ? { value: session } : undefined),
});

async function jsonOf(res: Response) {
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {}
  return { status: res.status, body: parsed };
}

describe("admin passkeys (routes + DB)", () => {
  let db: typeof import("@/db");
  let adminCookies: Cookies;

  beforeAll(async () => {
    db = await import("@/db");
    await db.deleteAllLocalAccounts();
    for (const c of await db.listAdminCredentials()) await db.deleteAdminCredential(c.id);
    await db.createLocalAccount("pkadmin", STRONG);
    const { createAdminSession } = await import("@/shared/auth");
    adminCookies = cookiesWith(await createAdminSession());
    (await import("@/shared/webauthn")).resetWebAuthnChallenges();
  });

  it("stays closed without a session (401) and to migration sessions (403)", async () => {
    const { POST } = await import("@/web/pages/api/giltza/auth/passkeys/register-options");
    const mk = (cookies: Cookies) =>
      POST({
        request: new Request("http://localhost/api/giltza/auth/passkeys/register-options", { method: "POST" }),
        cookies,
        clientAddress: IP,
      } as any);

    const anon = await jsonOf((await mk(noCookies)) as Response);
    expect(anon.status).toBe(401);

    const { createMigrationSession } = await import("@/shared/auth");
    const migration = await jsonOf((await mk(cookiesWith(await createMigrationSession()))) as Response);
    expect(migration.status).toBe(403);
    expect(migration.body.code).toBe("forbidden");
  });

  it("register-options issues a localhost-RP ceremony for the admin session; bogus attestations fail and burn the challenge", async () => {
    const { POST: options } = await import("@/web/pages/api/giltza/auth/passkeys/register-options");
    const { POST: register } = await import("@/web/pages/api/giltza/auth/passkeys/register");
    const mkReq = (path: string, body?: unknown) =>
      new Request(`http://localhost${path}`, {
        method: "POST",
        headers: { "Content-Type": "application/json" },
        body: body === undefined ? undefined : JSON.stringify(body),
      });

    const opts = await jsonOf(
      (await options({ request: mkReq("/api/giltza/auth/passkeys/register-options", {}), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(opts.status).toBe(200);
    expect(typeof opts.body.challenge).toBe("string");
    expect(opts.body.rp.id).toBe("localhost");

    const bogus = {
      id: "bogus-admin-cred",
      type: "public-key",
      rawId: "bogus-admin-cred",
      response: { clientDataJSON: "e30", attestationObject: "e30" },
    };
    // Step-up: a session alone is not enough to enroll a passkey.
    const noPassword = await jsonOf(
      (await register({ request: mkReq("/api/giltza/auth/passkeys/register", { response: bogus }), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(noPassword.status).toBe(400);
    expect(noPassword.body.code).toBe("invalid_body");
    expect(noPassword.body.field).toBe("currentPassword");

    const wrongPassword = await jsonOf(
      (await register({ request: mkReq("/api/giltza/auth/passkeys/register", { response: bogus, currentPassword: "WrongPass1!" }), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(wrongPassword.status).toBe(401);
    expect(wrongPassword.body.code).toBe("invalid_current_password");
    expect(await db.countAdminCredentials()).toBe(0);

    // The wrong-password attempt did not burn the challenge: with the
    // correct password the bogus attestation still reaches verification.
    const first = await jsonOf(
      (await register({ request: mkReq("/api/giltza/auth/passkeys/register", { response: bogus, currentPassword: STRONG }), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(first.status).toBe(403);
    expect(first.body.code).toBe("passkey_invalid");
    // Challenge was consumed by the failed attestation attempt.
    const replay = await jsonOf(
      (await register({ request: mkReq("/api/giltza/auth/passkeys/register", { response: bogus, currentPassword: STRONG }), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(replay.status).toBe(403);

    const missing = await jsonOf(
      (await register({ request: mkReq("/api/giltza/auth/passkeys/register", { currentPassword: STRONG }), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe("passkey_required");
    expect(await db.countAdminCredentials()).toBe(0);
  });

  it("credential store: create/list/touch/delete round-trip", async () => {
    const cred = await db.createAdminCredential({
      username: "pkadmin",
      credentialId: "YWRtaW4tY3JlZA",
      publicKey: "YWRtaW4tcHVi",
      transports: ["internal"],
      deviceType: "singleDevice",
      backedUp: false,
      label: "TestKey",
    });
    expect(cred.username).toBe("pkadmin");
    expect(await db.countAdminCredentials()).toBe(1);
    expect((await db.getAdminCredentialByCredentialId("YWRtaW4tY3JlZA"))?.label).toBe("TestKey");
    await db.touchAdminCredential(cred.credentialId, 7);
    const touched = await db.getAdminCredentialByCredentialId(cred.credentialId);
    expect(touched?.counter).toBe(7);
    expect(touched?.lastUsedAt).toBeString();
  });

  it("list route returns metadata only (never the public key)", async () => {
    const { GET } = await import("@/web/pages/api/giltza/auth/passkeys/index");
    const res = await jsonOf(
      (await GET({ request: new Request("http://localhost/api/giltza/auth/passkeys"), cookies: adminCookies, clientAddress: IP } as any)) as Response,
    );
    expect(res.status).toBe(200);
    expect(res.body.passkeys).toHaveLength(1);
    expect(res.body.passkeys[0].label).toBe("TestKey");
    expect(res.body.passkeys[0].publicKey).toBeUndefined();

    const anon = await jsonOf(
      (await GET({ request: new Request("http://localhost/api/giltza/auth/passkeys"), cookies: noCookies, clientAddress: IP } as any)) as Response,
    );
    expect(anon.status).toBe(401);
  });

  it("authentication-options validates ceremonyId and refuses when nothing is registered", async () => {
    const { POST } = await import("@/web/pages/api/giltza/auth/passkeys/authentication-options");
    const mk = (body: unknown) =>
      POST({
        request: new Request("http://localhost/api/giltza/auth/passkeys/authentication-options", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify(body),
        }),
        clientAddress: IP,
      } as any);

    const badId = await jsonOf((await mk({})) as Response);
    expect(badId.status).toBe(400);
    expect(badId.body.code).toBe("invalid_body");

    const ok = await jsonOf((await mk({ ceremonyId: "ceremony-1234" })) as Response);
    expect(ok.status).toBe(200);
    expect(ok.body.rpId).toBe("localhost");
    expect(ok.body.allowCredentials).toHaveLength(1);

    for (const c of await db.listAdminCredentials()) await db.deleteAdminCredential(c.id);
    const none = await jsonOf((await mk({ ceremonyId: "ceremony-5678" })) as Response);
    expect(none.status).toBe(403);
    expect(none.body.code).toBe("passkey_not_registered");
  });

  it("authenticate fails closed: unknown credential, missing/bogus assertion", async () => {
    const cred = await db.createAdminCredential({
      username: "pkadmin",
      credentialId: "YWRtaW4tY3JlZC0y",
      publicKey: "YWRtaW4tcHViLTI",
    });
    const { POST } = await import("@/web/pages/api/giltza/auth/passkeys/authenticate");
    const mk = (body: unknown) =>
      POST({
        request: new Request("http://localhost/api/giltza/auth/passkeys/authenticate", {
          method: "POST",
          headers: { "Content-Type": "application/json", "User-Agent": "bun-test" },
          body: JSON.stringify(body),
        }),
        cookies: noCookies,
        clientAddress: IP,
      } as any);

    const unknown = await jsonOf(
      (await mk({ ceremonyId: "ceremony-9999", response: { id: "nope", type: "public-key", response: {} } })) as Response,
    );
    expect(unknown.status).toBe(403);
    expect(unknown.body.code).toBe("passkey_invalid");

    const missing = await jsonOf((await mk({ ceremonyId: "ceremony-9999" })) as Response);
    expect(missing.status).toBe(403);
    expect(missing.body.code).toBe("passkey_required");

    const bogus = await jsonOf(
      (await mk({
        ceremonyId: "ceremony-9999",
        response: { id: cred.credentialId, type: "public-key", response: { clientDataJSON: "e30", authenticatorData: "e30", signature: "e30" } },
      })) as Response,
    );
    expect(bogus.status).toBe(403);
    expect(bogus.body.code).toBe("passkey_invalid");
  });

  it("revoke route: session required, bad id 400, unknown id 404, happy path removes it", async () => {
    const { DELETE } = await import("@/web/pages/api/giltza/auth/passkeys/[id]");
    const cred = (await db.listAdminCredentials())[0]!;

    const anon = await jsonOf((await DELETE({ params: { id: String(cred.id) }, cookies: noCookies, clientAddress: IP } as any)) as Response);
    expect(anon.status).toBe(401);

    const bad = await jsonOf((await DELETE({ params: { id: "abc" }, cookies: adminCookies, clientAddress: IP } as any)) as Response);
    expect(bad.status).toBe(400);

    const gone = await jsonOf((await DELETE({ params: { id: String(cred.id) }, cookies: adminCookies, clientAddress: IP } as any)) as Response);
    expect(gone.status).toBe(200);
    expect(await db.countAdminCredentials()).toBe(0);

    const again = await jsonOf((await DELETE({ params: { id: String(cred.id) }, cookies: adminCookies, clientAddress: IP } as any)) as Response);
    expect(again.status).toBe(404);
    expect(again.body.code).toBe("passkey_not_found");
  });

  it("ceremony id validation is strict (it keys the challenge slot)", async () => {
    const { isValidCeremonyId } = await import("@/shared/webauthn");
    expect(isValidCeremonyId("123e4567-e89b-12d3-a456-426614174000")).toBe(true);
    expect(isValidCeremonyId("short")).toBe(false);
    expect(isValidCeremonyId("has spaces in ittt")).toBe(false);
    expect(isValidCeremonyId("bad/slash-12345")).toBe(false);
    expect(isValidCeremonyId(42)).toBe(false);
    expect(isValidCeremonyId(undefined)).toBe(false);
  });
});
