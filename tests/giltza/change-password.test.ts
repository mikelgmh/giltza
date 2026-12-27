import { describe, it, expect, beforeEach, afterAll } from "bun:test";
import { unlinkSync, existsSync } from "fs";

// Same DB file/harness as auth-login.test.ts (process-wide singleton).
const TEST_DB = "test.sqlite";

process.env.DATABASE_PROVIDER = "sqlite";
process.env.DATABASE_URL = TEST_DB;

const savedHaUrl = process.env.HA_URL;
const savedHaToken = process.env.HA_TOKEN;
delete process.env.HA_URL;
delete process.env.HA_TOKEN;
const savedSessionSecret = process.env.SESSION_SECRET;
delete process.env.SESSION_SECRET;

if (existsSync(TEST_DB)) {
  try {
    unlinkSync(TEST_DB);
  } catch {}
}

afterAll(async () => {
  if (savedHaUrl === undefined) delete process.env.HA_URL;
  else process.env.HA_URL = savedHaUrl;
  if (savedHaToken === undefined) delete process.env.HA_TOKEN;
  else process.env.HA_TOKEN = savedHaToken;
  if (savedSessionSecret === undefined) delete process.env.SESSION_SECRET;
  else process.env.SESSION_SECRET = savedSessionSecret;
  const { setConfig } = await import("@/db");
  for (const k of ["ha_url", "ha_token", "external_url"]) {
    try {
      await setConfig(k, "");
    } catch {}
  }
  try {
    const { deleteAllLocalAccounts } = await import("@/db/local-account");
    await deleteAllLocalAccounts();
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
const NEW_STRONG = "NuevaClave2@";

async function clearState() {
  const { setConfig } = await import("@/db");
  const { deleteAllLocalAccounts } = await import("@/db/local-account");
  await deleteAllLocalAccounts();
  for (const k of ["ha_url", "ha_token", "external_url", "setup_seen"]) {
    await setConfig(k, "");
  }
}

beforeEach(async () => {
  await clearState();
});

type Cookies = { get: (name: string) => { value: string } | undefined };
const noCookies: Cookies = { get: () => undefined };
function cookiesWith(session: string): Cookies {
  return { get: (name: string) => (name === "session" ? { value: session } : undefined) };
}

function sessionFromSetCookie(setCookie: string | null): string {
  expect(setCookie).toBeString();
  const m = /^session=([^;]+)/.exec(setCookie!);
  expect(m).not.toBeNull();
  return m![1]!;
}

async function loginSession(username: string, password: string, clientAddress?: string): Promise<string> {
  const { POST } = await import("@/web/pages/api/giltza/auth/login");
  const res = (await POST({
    request: new Request("http://localhost/api/giltza/auth/login", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify({ username, password }),
    }),
    cookies: noCookies,
    clientAddress,
  } as any)) as Response;
  expect(res.status).toBe(200);
  return sessionFromSetCookie(res.headers.get("set-cookie"));
}

async function changePassword(
  body: unknown,
  cookies: Cookies,
  clientAddress?: string,
) {
  const { POST } = await import("@/web/pages/api/giltza/auth/change-password");
  const res = (await POST({
    request: new Request("http://localhost/api/giltza/auth/change-password", {
      method: "POST",
      headers: { "Content-Type": "application/json" },
      body: JSON.stringify(body),
    }),
    cookies,
    clientAddress,
  } as any)) as Response;
  let parsed: any = null;
  try {
    parsed = await res.json();
  } catch {}
  return { status: res.status, body: parsed, setCookie: res.headers.get("set-cookie") };
}

const goodBody = (over: Record<string, unknown> = {}) => ({
  currentPassword: STRONG,
  newPassword: NEW_STRONG,
  confirmPassword: NEW_STRONG,
  ...over,
});

describe("POST /api/giltza/auth/change-password", () => {
  it("401 without a session (and changes nothing)", async () => {
    const { createLocalAccount, getLocalAccountRow, verifyLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-anon", STRONG);
    const before = (await getLocalAccountRow("cp-anon"))!.passwordHash;
    const r = await changePassword(goodBody(), noCookies);
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("unauthorized");
    expect((await getLocalAccountRow("cp-anon"))!.passwordHash).toBe(before);
    expect(await verifyLocalAccount("cp-anon", STRONG)).toBe(true);
  });

  it("403 with a migration session (subject ha-migration can never change the password)", async () => {
    const { createLocalAccount, getLocalAccountRow, verifyLocalAccount } = await import("@/db/local-account");
    const { createMigrationSession } = await import("@/shared/auth");
    await createLocalAccount("cp-mig", STRONG);
    const before = (await getLocalAccountRow("cp-mig"))!.passwordHash;
    const migration = await createMigrationSession();
    expect(migration.split(":")[0]).toBe("ha-migration");
    const r = await changePassword(goodBody(), cookiesWith(migration));
    expect(r.status).toBe(403);
    expect(r.body.code).toBe("forbidden");
    expect((await getLocalAccountRow("cp-mig"))!.passwordHash).toBe(before);
    expect(await verifyLocalAccount("cp-mig", STRONG)).toBe(true);
    expect(await verifyLocalAccount("cp-mig", NEW_STRONG)).toBe(false);
  });

  it("401 on a wrong current password, field currentPassword, hash untouched", async () => {
    const { createLocalAccount, getLocalAccountRow, verifyLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-wrong", STRONG);
    const session = await loginSession("cp-wrong", STRONG);
    const before = (await getLocalAccountRow("cp-wrong"))!.passwordHash;
    const r = await changePassword(goodBody({ currentPassword: "WrongPass1!" }), cookiesWith(session));
    expect(r.status).toBe(401);
    expect(r.body.code).toBe("invalid_current_password");
    expect(r.body.field).toBe("currentPassword");
    expect(r.setCookie).toBeNull();
    expect((await getLocalAccountRow("cp-wrong"))!.passwordHash).toBe(before);
    expect(await verifyLocalAccount("cp-wrong", STRONG)).toBe(true);
    // The presented session still works (a failed attempt must not rotate it).
    const { verifyAdminSession } = await import("@/shared/auth");
    expect(await verifyAdminSession(session)).toBe(true);
  });

  it("400 on a weak new password and on a mismatched confirmation, hash untouched", async () => {
    const { createLocalAccount, getLocalAccountRow, verifyLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-policy", STRONG);
    const session = await loginSession("cp-policy", STRONG);
    const before = (await getLocalAccountRow("cp-policy"))!.passwordHash;

    const weak = await changePassword(
      goodBody({ newPassword: "weak", confirmPassword: "weak" }),
      cookiesWith(session),
    );
    expect(weak.status).toBe(400);
    expect(weak.body.code).toBe("weak_password");
    expect(weak.body.field).toBe("newPassword");

    const mismatch = await changePassword(
      goodBody({ confirmPassword: "OtraClave3#" }),
      cookiesWith(session),
    );
    expect(mismatch.status).toBe(400);
    expect(mismatch.body.code).toBe("password_mismatch");
    expect(mismatch.body.field).toBe("confirmPassword");

    expect((await getLocalAccountRow("cp-policy"))!.passwordHash).toBe(before);
    expect(await verifyLocalAccount("cp-policy", STRONG)).toBe(true);
  });

  it("400 invalid_body naming the first missing field", async () => {
    const { createLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-missing", STRONG);
    const session = await loginSession("cp-missing", STRONG);
    const r = await changePassword({ newPassword: NEW_STRONG, confirmPassword: NEW_STRONG }, cookiesWith(session));
    expect(r.status).toBe(400);
    expect(r.body.code).toBe("invalid_body");
    expect(r.body.field).toBe("currentPassword");
  });

  it("success: hash rotates (old password dead, new one live), presented session revoked, new session works", async () => {
    const { createLocalAccount, getLocalAccountRow, verifyLocalAccount } = await import("@/db/local-account");
    const { verifyAdminSession } = await import("@/shared/auth");
    const { getAdminUserId } = await import("@/shared/admin-auth");
    await createLocalAccount("cp-ok", STRONG);
    const session = await loginSession("cp-ok", STRONG);
    const before = (await getLocalAccountRow("cp-ok"))!.passwordHash;

    const r = await changePassword(goodBody(), cookiesWith(session));
    expect(r.status).toBe(200);
    expect(r.body.ok).toBe(true);
    const fresh = sessionFromSetCookie(r.setCookie);
    expect(fresh).not.toBe(session);

    // Hash rotated with a new salt; plaintext never stored.
    const after = (await getLocalAccountRow("cp-ok"))!.passwordHash;
    expect(after).not.toBe(before);
    expect(after).toMatch(/^scrypt\$16384\$8\$1\$[0-9a-f]{32}\$[0-9a-f]{64}$/);
    expect(after).not.toContain(NEW_STRONG);
    expect(await verifyLocalAccount("cp-ok", STRONG)).toBe(false);
    expect(await verifyLocalAccount("cp-ok", NEW_STRONG)).toBe(true);

    // Presented cookie revoked everywhere; the rotated one is a live session.
    expect(await verifyAdminSession(session)).toBe(false);
    expect(await verifyAdminSession(fresh)).toBe(true);
    const request = new Request("http://localhost/api/giltza/status");
    expect(await getAdminUserId(request, cookiesWith(fresh))).toBe("session");
    expect(await getAdminUserId(request, cookiesWith(session))).toBeNull();
    const { GET: statusGet } = await import("@/web/pages/api/giltza/status");
    const oldRes = (await statusGet({ request, cookies: cookiesWith(session) } as any)) as Response;
    expect(oldRes.status).toBe(403);
    const newRes = (await statusGet({ request, cookies: cookiesWith(fresh) } as any)) as Response;
    expect(newRes.status).toBe(200);

    // Login now takes the new password; the old one gets the generic 401.
    const { POST: loginPost } = await import("@/web/pages/api/giltza/auth/login");
    const loginWith = async (password: string) =>
      (await loginPost({
        request: new Request("http://localhost/api/giltza/auth/login", {
          method: "POST",
          headers: { "Content-Type": "application/json" },
          body: JSON.stringify({ username: "cp-ok", password }),
        }),
        cookies: noCookies,
      } as any)) as Response;
    expect((await loginWith(STRONG)).status).toBe(401);
    expect((await loginWith(NEW_STRONG)).status).toBe(200);
  });

  it("rate-limits repeated wrong-current attempts (shared login bucket, 429)", async () => {
    const { createLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-limited", STRONG);
    const ip = "203.0.113.211";
    const session = await loginSession("cp-limited", STRONG, ip);
    let last: Awaited<ReturnType<typeof changePassword>> | null = null;
    for (let i = 0; i < 11; i++) {
      last = await changePassword(goodBody({ currentPassword: "WrongPass1!" }), cookiesWith(session), ip);
      if (i < 10) expect(last.status).toBe(401);
    }
    expect(last!.status).toBe(429);
    expect(last!.body.code).toBe("rate_limited");
  });

  it("a successful change resets the bucket (9 failures, success, 9 more failures — never 429)", async () => {
    const { createLocalAccount } = await import("@/db/local-account");
    await createLocalAccount("cp-reset", STRONG);
    const ip = "203.0.113.212";
    const session = await loginSession("cp-reset", STRONG, ip);
    for (let i = 0; i < 9; i++) {
      const r = await changePassword(goodBody({ currentPassword: "WrongPass1!" }), cookiesWith(session), ip);
      expect(r.status).toBe(401);
    }
    const ok = await changePassword(goodBody(), cookiesWith(session), ip);
    expect(ok.status).toBe(200);
    const fresh = cookiesWith(sessionFromSetCookie(ok.setCookie));
    for (let i = 0; i < 9; i++) {
      // STRONG is now wrong as "current" too — any wrong value proves the bucket reset.
      const r = await changePassword(goodBody({ currentPassword: "WrongPass1!" }), fresh, ip);
      expect(r.status).toBe(401);
    }
  });

  it("add-on mode answers 400 not_needed (fresh subprocess with SUPERVISOR_TOKEN)", async () => {
    const script = [
      "(async () => {",
      '  const { POST } = await import("./src/web/pages/api/giltza/auth/change-password.ts");',
      '  const res = await POST({ request: new Request("http://localhost/api/giltza/auth/change-password", { method: "POST", headers: { "Content-Type": "application/json" }, body: JSON.stringify({ currentPassword: "x", newPassword: "ClaveSegura1!", confirmPassword: "ClaveSegura1!" }) }), cookies: { get: () => undefined }, clientAddress: "127.0.0.1" });',
      "  const body = await res.json();",
      "  console.log(JSON.stringify({ status: res.status, code: body.code }));",
      "})().catch((e) => { console.error(e); process.exit(1); });",
    ].join("\n");
    const proc = Bun.spawnSync(["bun", "-e", script], {
      cwd: process.cwd(),
      env: { ...process.env, SUPERVISOR_TOKEN: "test-addon-token", DATABASE_PROVIDER: "sqlite", DATABASE_URL: TEST_DB },
    });
    expect(proc.exitCode).toBe(0);
    const out = proc.stdout.toString().trim();
    expect(out).toContain('"status":400');
    expect(out).toContain('"code":"not_needed"');
  });
});
