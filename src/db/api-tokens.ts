import { createHash, randomBytes } from "crypto";
import { desc, eq } from "drizzle-orm";
import { apiTokensTable, getDb, nowSql } from "./connection";
import { getConfig, setConfig } from "./config";

/**
 * API tokens for programmatic access (Home Assistant integration, scripts).
 * The plaintext token (`gz_` + 32 random bytes, base64url) is shown ONCE at
 * creation; only its SHA-256 hash is stored. Revocation is soft
 * (`revoked_at`) so the admin UI keeps an audit trail of dead keys.
 *
 * T16 hardening:
 * - Expiry: every token minted through the console/API route carries an
 *   `expires_at` (default 90 days, selectable). Rows minted before T16 have
 *   NULL expiry and KEEP WORKING until revoked (legacy choice) — only an
 *   explicit `expiresAt: null` at this store level recreates that state.
 * - Epoch: each token is stamped with the current token epoch (config key
 *   `api_token_epoch`, default 0). Changing the admin password bumps the
 *   epoch, so tokens minted before the change stop authenticating while
 *   tokens minted after it (stamped with the new epoch) work.
 */

/**
 * Token scopes (`scope` column is free TEXT in both dialects — no CHECK
 * constraint, so `approve` needs no migration and existing rows are
 * untouched). The scopes are NOT a hierarchy: `write` does not imply
 * `approve`, and `approve` implies only open-request listing (write-level
 * view) plus approve/deny on a single request. Capability checks live in
 * `@/shared/api-auth` (`authenticateApiToken` / `...ForScopes`).
 */
export type ApiTokenScope = "read" | "write" | "approve";

export interface ApiTokenRecord {
  id: number;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  /** DB timestamp `YYYY-MM-DD HH:MM:SS` (UTC wall), or null for legacy rows. */
  expiresAt: string | null;
  tokenEpoch: number;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiToken extends ApiTokenRecord {
  /** Plaintext token — returned exactly once, at creation time. */
  token: string;
}

export interface CreateApiTokenOptions {
  /** Explicit expiry: DB `YYYY-MM-DD HH:MM:SS` or ISO string. Null = legacy no-expiry (store-level only; the console/API route never passes null). */
  expiresAt?: string | null;
  /** Relative expiry in days (1..3650). Default {@link DEFAULT_API_TOKEN_TTL_DAYS}. Ignored when `expiresAt` is set. */
  expiresInDays?: number;
  /** Clock override for tests. */
  now?: Date;
}

/** Default lifetime of newly minted tokens when the caller does not choose one. */
export const DEFAULT_API_TOKEN_TTL_DAYS = 90;
/** Upper bound accepted for `expiresInDays` (10 years). */
export const MAX_API_TOKEN_TTL_DAYS = 3650;
/** Config key holding the current token epoch (see header comment). */
export const API_TOKEN_EPOCH_CONFIG_KEY = "api_token_epoch";

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Format a Date the way the DB text timestamps look (local, second precision). */
export function formatDbTimestamp(d: Date): string {
  // UTC getters: token timestamps are DB-generated like nowSql defaults
  // (created_at is UTC), so last_used_at must store a UTC wall too.
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}

/** Parse a DB text timestamp (UTC wall) or ISO string; null when unparseable. */
export function parseApiTokenTimestamp(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** True when the token carries an expiry that has already passed. Legacy
 *  rows (null expiry) and unparseable values never count as expired here. */
export function isApiTokenExpired(record: Pick<ApiTokenRecord, "expiresAt">, now: Date = new Date()): boolean {
  const exp = parseApiTokenTimestamp(record.expiresAt);
  return exp !== null && exp.getTime() <= now.getTime();
}

/** Current token epoch from config (0 when unset/unparseable: legacy default). */
export async function getApiTokenEpoch(): Promise<number> {
  const raw = await getConfig(API_TOKEN_EPOCH_CONFIG_KEY).catch(() => null);
  const n = raw === null ? NaN : Number.parseInt(raw, 10);
  return Number.isInteger(n) && n >= 0 ? n : 0;
}

/**
 * Bump the token epoch by one. Called by the admin change-password flow
 * after every check passes and BEFORE the new password is stored, so a
 * failure here aborts the change instead of leaving pre-change tokens
 * alive under the new password. Returns the new epoch.
 */
export async function bumpApiTokenEpoch(): Promise<number> {
  const next = (await getApiTokenEpoch()) + 1;
  await setConfig(API_TOKEN_EPOCH_CONFIG_KEY, String(next));
  return next;
}

function toRecord(row: any): ApiTokenRecord {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: row.scope === "write" || row.scope === "approve" ? row.scope : "read",
    expiresAt: row.expiresAt ?? row.expires_at ?? null,
    tokenEpoch: Number(row.tokenEpoch ?? row.token_epoch ?? 0) || 0,
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt ?? null,
    revokedAt: row.revokedAt ?? null,
  };
}

/** Resolve the expiry to store for a new token (see header comment). */
function resolveExpiresAt(opts: CreateApiTokenOptions): string | null {
  if (opts.expiresAt !== undefined) {
    if (opts.expiresAt === null) return null;
    const parsed = parseApiTokenTimestamp(opts.expiresAt);
    if (!parsed) throw new Error("expiresAt must be a valid date-time");
    return formatDbTimestamp(parsed);
  }
  const days = opts.expiresInDays ?? DEFAULT_API_TOKEN_TTL_DAYS;
  if (!Number.isInteger(days) || days < 1 || days > MAX_API_TOKEN_TTL_DAYS) {
    throw new Error(`expiresInDays must be an integer between 1 and ${MAX_API_TOKEN_TTL_DAYS}`);
  }
  const base = opts.now ?? new Date();
  return formatDbTimestamp(new Date(base.getTime() + days * 24 * 60 * 60 * 1000));
}

export async function createApiToken(
  name: string,
  scope: ApiTokenScope,
  opts: CreateApiTokenOptions = {},
): Promise<CreatedApiToken> {
  const token = `gz_${randomBytes(32).toString("base64url")}`;
  const prefix = token.slice(0, 12);
  const expiresAt = resolveExpiresAt(opts);
  const tokenEpoch = await getApiTokenEpoch();
  const db = await getDb();
  const inserted = await db
    .insert(apiTokensTable)
    .values({ name, tokenHash: hashApiToken(token), prefix, scope, expiresAt, tokenEpoch })
    .returning();
  const row = inserted[0] ?? (await db.select().from(apiTokensTable).where(eq(apiTokensTable.tokenHash, hashApiToken(token))).limit(1))[0];
  return { ...toRecord(row), token };
}

export async function listApiTokens(): Promise<ApiTokenRecord[]> {
  const db = await getDb();
  const rows = await db.select().from(apiTokensTable).orderBy(desc(apiTokensTable.id));
  return rows.map(toRecord);
}

export async function revokeApiToken(id: number): Promise<boolean> {
  const db = await getDb();
  const rows = await db.select({ id: apiTokensTable.id, revokedAt: apiTokensTable.revokedAt }).from(apiTokensTable).where(eq(apiTokensTable.id, id)).limit(1);
  if (!rows.length || rows[0].revokedAt) return false;
  await db.update(apiTokensTable).set({ revokedAt: nowSql }).where(eq(apiTokensTable.id, id));
  return true;
}

export async function findApiTokenByHash(hash: string): Promise<ApiTokenRecord | null> {
  const db = await getDb();
  const rows = await db.select().from(apiTokensTable).where(eq(apiTokensTable.tokenHash, hash)).limit(1);
  return rows.length ? toRecord(rows[0]) : null;
}

/** Stamp `last_used_at` with the DB clock format ("YYYY-MM-DD HH:MM:SS", local). */
export async function touchApiToken(id: number, when: string): Promise<void> {
  const db = await getDb();
  await db.update(apiTokensTable).set({ lastUsedAt: when }).where(eq(apiTokensTable.id, id));
}
