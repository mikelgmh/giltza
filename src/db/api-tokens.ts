import { createHash, randomBytes } from "crypto";
import { desc, eq } from "drizzle-orm";
import { apiTokensTable, getDb, nowSql } from "./connection";

/**
 * API tokens for programmatic access (Home Assistant integration, scripts).
 * The plaintext token (`gz_` + 32 random bytes, base64url) is shown ONCE at
 * creation; only its SHA-256 hash is stored. Revocation is soft
 * (`revoked_at`) so the admin UI keeps an audit trail of dead keys.
 */

export type ApiTokenScope = "read" | "write";

export interface ApiTokenRecord {
  id: number;
  name: string;
  prefix: string;
  scope: ApiTokenScope;
  createdAt: string;
  lastUsedAt: string | null;
  revokedAt: string | null;
}

export interface CreatedApiToken extends ApiTokenRecord {
  /** Plaintext token — returned exactly once, at creation time. */
  token: string;
}

export function hashApiToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

function toRecord(row: any): ApiTokenRecord {
  return {
    id: row.id,
    name: row.name,
    prefix: row.prefix,
    scope: row.scope === "write" ? "write" : "read",
    createdAt: row.createdAt,
    lastUsedAt: row.lastUsedAt ?? null,
    revokedAt: row.revokedAt ?? null,
  };
}

export async function createApiToken(name: string, scope: ApiTokenScope): Promise<CreatedApiToken> {
  const token = `gz_${randomBytes(32).toString("base64url")}`;
  const prefix = token.slice(0, 12);
  const db = await getDb();
  const inserted = await db
    .insert(apiTokensTable)
    .values({ name, tokenHash: hashApiToken(token), prefix, scope })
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

/** Format a Date the way the DB text timestamps look (local, second precision). */
export function formatDbTimestamp(d: Date): string {
  // UTC getters: token timestamps are DB-generated like nowSql defaults
  // (created_at is UTC), so last_used_at must store a UTC wall too.
  const p = (n: number) => String(n).padStart(2, "0");
  return `${d.getUTCFullYear()}-${p(d.getUTCMonth() + 1)}-${p(d.getUTCDate())} ${p(d.getUTCHours())}:${p(d.getUTCMinutes())}:${p(d.getUTCSeconds())}`;
}
