import { createHash, createHmac, randomBytes, timingSafeEqual } from "node:crypto";

/**
 * Admin sessions for the standalone web console.
 *
 * The add-on needs no sessions: the Supervisor ingress proxy authenticates
 * the HA user before proxying. Outside the add-on the admin signs in with
 * the LOCAL Giltza account (username + password created in the first-run
 * wizard; see `POST /api/giltza/auth/login`) and the server answers with
 * one of these signed cookies (`session`). Legacy installs created before
 * local accounts existed may still authenticate once with the stored HA
 * token to migrate (see the login endpoint). Either way the cookie is
 * signed with `getSessionSecret()` — an independent secret (env
 * `SESSION_SECRET` or a random DB row), NEVER derived from the HA token,
 * so rotating the HA token never invalidates sessions by itself. The
 * subject stays the fixed `SESSION_SUBJECT` label for compatibility with
 * live sessions issued by older builds.
 */

export interface AdminSession {
  subject: string;
  expiresAt: number;
}

export const SESSION_SUBJECT = "ha-admin";
export const SESSION_TTL = 12 * 60 * 60 * 1000; // 12 hours
export const SESSION_COOKIE = "session";

/**
 * Legacy-migration session subject: a deliberately narrow credential,
 * valid only to create the first local account (see
 * POST /auth/create-local-account). It is NOT an admin session:
 * `verifyAdminSession`/`getAdminUserId` never accept it, so every
 * dashboard endpoint answers 403 to it. Short TTL, and it dies the
 * moment a local account exists (state-bound invalidation in
 * `verifyMigrationSession`).
 */
export const MIGRATION_SUBJECT = "ha-migration";
export const MIGRATION_TTL = 10 * 60 * 1000; // 10 minutes

/** Known placeholder that must NEVER be accepted as a signing secret. */
export const PLACEHOLDER_SESSION_SECRET = "change-me-in-production";

/**
 * Minimum length for a usable session signing secret (T2): a random value
 * of at least 32 characters (e.g. `openssl rand -hex 32`, which yields 64
 * hex characters). Shorter values are treated as unset: they can never
 * sign a session, and `getSessionSecret` falls back to the random DB
 * secret instead of honouring a guessable/short env secret.
 */
export const MIN_SESSION_SECRET_LENGTH = 32;

/**
 * Placeholder values that must NEVER be accepted as a signing secret,
 * including the historic code default, the `.env.example` example and the
 * `ha-test` compose default. Matched case-insensitively. Most of these
 * are also shorter than MIN_SESSION_SECRET_LENGTH, so the length rule
 * rejects them too — the denylist is defence in depth for long
 * placeholders an operator might copy verbatim from old docs/examples.
 */
export const KNOWN_PLACEHOLDER_SESSION_SECRETS: readonly string[] = [
  PLACEHOLDER_SESSION_SECRET,
  "cambia-esto-en-produccion",
  "cambia-esto-en-prod",
  "change-me-in-production-please-change-me",
  "cambia-esto-en-produccion-por-favor",
  "please-change-this-secret-in-production",
];

const PLACEHOLDER_SET = new Set(KNOWN_PLACEHOLDER_SESSION_SECRETS.map((s) => s.toLowerCase()));

function usableSecret(raw: string | null | undefined): string {
  const t = (raw ?? "").trim();
  if (!t || t.length < MIN_SESSION_SECRET_LENGTH) return "";
  return PLACEHOLDER_SET.has(t.toLowerCase()) ? "" : t;
}

/** True when `raw` may be used as a session signing secret (T2 rules). */
export function isUsableSessionSecret(raw: string | null | undefined): boolean {
  return usableSecret(raw) !== "";
}

function sign(data: string, secret: string): string {
  return createHmac("sha256", secret).update(data).digest("hex");
}

function safeEqual(a: string, b: string): boolean {
  if (a.length !== b.length) return false;
  return timingSafeEqual(Buffer.from(a), Buffer.from(b));
}

/** Create a signed session token for `subject` (pure: secret is passed in).
 *  Fail-closed: an empty, placeholder or shorter-than-32-chars secret can
 *  never mint a session. */
export function createSession(subject: string, secret: string, ttlMs: number = SESSION_TTL): string {
  const clean = String(subject).trim();
  if (!clean || clean.includes(":")) throw new Error("Invalid session subject");
  const usable = usableSecret(secret);
  if (!usable) throw new Error("Refusing to create a session with an empty, placeholder or too-short (<32 chars) secret");
  const data = `${clean}:${Date.now() + ttlMs}`;
  return `${data}:${sign(data, usable)}`;
}

/** Verify a session token against `secret`. Returns the session or null.
 *  Fail-closed: an empty/placeholder/too-short secret verifies nothing, ever. */
export function verifySession(token: string, secret: string): AdminSession | null {
  const usable = usableSecret(secret);
  if (!token || !usable) return null;
  secret = usable;
  const idx = token.lastIndexOf(":");
  if (idx < 0) return null;
  const data = token.slice(0, idx);
  const sig = token.slice(idx + 1);
  if (!safeEqual(sig, sign(data, secret))) return null;
  const sep = data.lastIndexOf(":");
  if (sep < 0) return null;
  const subject = data.slice(0, sep);
  const expiresAt = parseInt(data.slice(sep + 1), 10);
  if (!subject || !Number.isInteger(expiresAt)) return null;
  if (Date.now() > expiresAt) return null;
  return { subject, expiresAt };
}

/**
 * Effective signing secret: the `SESSION_SECRET` env var wins; otherwise the
 * persisted `session_secret` row in the DB (generated once on first boot).
 * Read live from `process.env` so tests and operators can rotate it without
 * a restart. FAIL-CLOSED: known placeholder values (the historic
 * `"change-me-in-production"`, the `.env.example` example and the
 * `ha-test` default) and any secret shorter than
 * MIN_SESSION_SECRET_LENGTH (32), in env OR stored in the DB by an old
 * install, are treated as unset — never returned as a valid secret — and
 * when no usable secret can be obtained (e.g. DB down with no env secret)
 * this returns "" so session creation refuses and verification denies
 * everything, instead of ever falling back to a guessable value.
 */
export async function getSessionSecret(): Promise<string> {
  const env = usableSecret(process.env.SESSION_SECRET);
  if (env) return env;
  try {
    const { getConfig, setConfig } = await import("@/db/config");
    const stored = usableSecret(await getConfig("session_secret"));
    if (stored) return stored;
    const fresh = randomBytes(32).toString("hex");
    await setConfig("session_secret", fresh);
    console.log("🔑 Generated a new session secret (stored in the database).");
    return fresh;
  } catch {
    // DB unavailable and no usable env secret: fail closed.
    return "";
  }
}

/** Create an admin session cookie value using the effective secret. */
export async function createAdminSession(): Promise<string> {
  return createSession(SESSION_SUBJECT, await getSessionSecret());
}

/**
 * Logout revocation for stateless HMAC sessions (b2): a durable denylist
 * in the config table, keyed by the SHA-256 of the presented token and
 * expiring with the token itself. Clearing the browser cookie alone is
 * not revocation — anyone holding a copy kept working until TTL; now
 * `POST /auth/logout` records the token here and verification rejects it
 * immediately (across restarts too). Entries are pruned lazily on revoke.
 */
function revokeKey(token: string): string {
  return `revoked:${createHash("sha256").update(token).digest("hex")}`;
}

function tokenExpiryMs(token: string): number {
  const exp = Number(token.split(":")[1]);
  return Number.isInteger(exp) && exp > 0 ? exp : Date.now() + SESSION_TTL;
}

async function pruneRevokedSessions(): Promise<void> {
  try {
    const { getDb, configTable } = await import("@/db/connection");
    const { eq, like } = await import("drizzle-orm");
    const db = await getDb();
    const rows = await db.select().from(configTable).where(like(configTable.key, "revoked:%"));
    const now = Date.now();
    for (const row of rows as Array<{ key: string; value: string }>) {
      const exp = parseInt(String(row.value), 10);
      if (!Number.isInteger(exp) || exp < now) {
        await db.delete(configTable).where(eq(configTable.key, row.key));
      }
    }
  } catch {
    /* best effort cleanup only */
  }
}

/** Record a session token as revoked (logout). Never throws. */
export async function revokeSession(token: string | null | undefined): Promise<void> {
  if (!token) return;
  try {
    const { setConfig } = await import("@/db/config");
    await pruneRevokedSessions();
    await setConfig(revokeKey(token), String(tokenExpiryMs(token)));
  } catch {
    /* DB unavailable: nothing durable to record against */
  }
}

/** Whether this exact token has been revoked at logout. */
export async function isSessionRevoked(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  try {
    const { getConfig } = await import("@/db/config");
    const v = await getConfig(revokeKey(token));
    if (!v) return false;
    const exp = parseInt(v, 10);
    return Number.isInteger(exp) && Date.now() <= exp;
  } catch {
    return false;
  }
}

/** Verify an admin session cookie value using the effective secret. */
export async function verifyAdminSession(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  const secret = await getSessionSecret();
  if (!secret) return false;
  const s = verifySession(token, secret);
  if (s === null || s.subject !== SESSION_SUBJECT) return false;
  return !(await isSessionRevoked(token));
}

/** Create a short-lived, create-account-only migration session. */
export async function createMigrationSession(): Promise<string> {
  return createSession(MIGRATION_SUBJECT, await getSessionSecret(), MIGRATION_TTL);
}

/**
 * Verify a migration session: signature + subject + TTL… and state.
 * Once a local administrator account exists, migration sessions are
 * dead by construction (the one thing they existed for is done), so a
 * copied pre-creation cookie upgrades to nothing.
 */
export async function verifyMigrationSession(token: string | null | undefined): Promise<boolean> {
  if (!token) return false;
  const secret = await getSessionSecret();
  if (!secret) return false;
  const s = verifySession(token, secret);
  if (s === null || s.subject !== MIGRATION_SUBJECT) return false;
  if (await isSessionRevoked(token)) return false;
  try {
    const { hasLocalAccount } = await import("@/db/local-account");
    if (await hasLocalAccount()) return false;
  } catch {
    return false; // fail closed: cannot prove the pre-account state
  }
  return true;
}
