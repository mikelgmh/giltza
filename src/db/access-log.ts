import { desc } from "drizzle-orm";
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
  return await db.select().from(accessLogTable).orderBy(desc(accessLogTable.createdAt)).limit(limit);
}

/**
 * Recent log entries. Guest-links only: names are resolved from `guests`
 * by the caller (see the activity endpoint).
 */
export async function getRecentLogsWithUsers(limit: number = 50): Promise<AccessLogRow[]> {
  return getRecentLogs(limit);
}
