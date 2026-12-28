import { and, desc, eq, gte, lte, sql } from "drizzle-orm";
import { getDb, accessLogTable } from "./connection";

export interface AccessLogRow {
  id: number;
  userId: number | null;
  pinHash: string | null;
  entityId: string;
  success: number;
  ip: string | null;
  guestSlug: string | null;
  /** B01 motive/outcome code (outside_area, entity_exhausted, ha_error, ok…); null on legacy rows. */
  errorCode: string | null;
  /** B01 device label snapshot at attempt time; null when unknown/unlabelled. */
  deviceLabel: string | null;
  createdAt: string;
}

export async function logAccess(params: {
  userId?: number | null;
  pinHash?: string | null;
  entityId: string;
  success: boolean;
  ip?: string | null;
  guestSlug?: string | null;
  errorCode?: string | null;
  deviceLabel?: string | null;
}): Promise<void> {
  const db = await getDb();
  await db.insert(accessLogTable).values({
    userId: params.userId ?? null,
    pinHash: params.pinHash ?? null,
    entityId: params.entityId,
    success: params.success ? 1 : 0,
    ip: params.ip ?? null,
    guestSlug: params.guestSlug ?? null,
    errorCode: params.errorCode ?? null,
    deviceLabel: params.deviceLabel ?? null,
  });
}

export async function getRecentLogs(limit: number = 50): Promise<AccessLogRow[]> {
  const db = await getDb();
  // created_at has one-second resolution in both schemas, so `id` must break
  // same-second ties — otherwise LIMIT can drop the newest rows arbitrarily.
  return await db.select().from(accessLogTable).orderBy(desc(accessLogTable.createdAt), desc(accessLogTable.id)).limit(limit);
}

/**
 * Recent log entries. Guest-links only: names are resolved from `guests`
 * by the caller (see the activity endpoint).
 */
export async function getRecentLogsWithUsers(limit: number = 50): Promise<AccessLogRow[]> {
  return getRecentLogs(limit);
}

/**
 * B03: diagnosable activity query — server-side filters + bounded
 * limit/offset at the DB (never loads the whole log). `from`/`to` are
 * DB-format "YYYY-MM-DD HH:MM:SS" bounds (inclusive) already normalized by
 * the endpoint. Order: newest first; `id` breaks same-second ties so
 * pagination is stable (previously ties were in arbitrary DB order).
 */
export interface ActivityFilters {
  guestSlug?: string | null;
  success?: boolean | null;
  entityId?: string | null;
  from?: string | null;
  to?: string | null;
}

/** Single WHERE builder shared by the page query and the total count, so
 *  both always apply exactly the same filters. */
function buildActivityWhere(filters: ActivityFilters) {
  const conds = [];
  if (filters.guestSlug) conds.push(eq(accessLogTable.guestSlug, filters.guestSlug));
  if (filters.success !== null && filters.success !== undefined) {
    conds.push(eq(accessLogTable.success, filters.success ? 1 : 0));
  }
  if (filters.entityId) conds.push(eq(accessLogTable.entityId, filters.entityId));
  if (filters.from) conds.push(gte(accessLogTable.createdAt, filters.from));
  if (filters.to) conds.push(lte(accessLogTable.createdAt, filters.to));
  return conds.length > 0 ? and(...conds) : undefined;
}

export async function getActivityLogs(
  filters: ActivityFilters,
  limit: number,
  offset: number = 0,
): Promise<AccessLogRow[]> {
  const db = await getDb();
  let q = db.select().from(accessLogTable);
  const where = buildActivityWhere(filters);
  if (where) q = q.where(where);
  return await q.orderBy(desc(accessLogTable.createdAt), desc(accessLogTable.id)).limit(limit).offset(offset);
}

/**
 * Total rows matching `filters`, computed in SQL with COUNT(*) over the
 * same WHERE as getActivityLogs (buildActivityWhere) — never by counting
 * loaded rows. `count(*)` is dialect-portable in the shared Drizzle layer
 * (SQLite returns a number; Postgres may return the int8 as a string, so
 * the result is coerced with Number()).
 */
export async function countActivityLogs(filters: ActivityFilters): Promise<number> {
  const db = await getDb();
  let q = db.select({ total: sql<number>`count(*)` }).from(accessLogTable);
  const where = buildActivityWhere(filters);
  if (where) q = q.where(where);
  const rows = await q;
  return Number(rows[0]?.total ?? 0);
}
