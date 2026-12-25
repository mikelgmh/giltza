import { eq, asc } from "drizzle-orm";
import { getDb, entitiesTable, nowSql } from "./connection";
import type { Entity } from "./types";

function rowToEntity(row: any): Entity {
  return {
    id: row.id,
    name: row.name,
    entity_id: row.entityId,
    domain: row.domain,
    service: row.service,
    payload: typeof row.payload === "string" ? row.payload : null,
    created_at: row.createdAt,
  };
}

/**
 * B10: per-device service-call payload bounds. Validated AT SAVE TIME only
 * (never at open): when present it must be a JSON object (given directly or
 * as a JSON string) whose normalized serialization fits this byte cap.
 */
export const PAYLOAD_MAX_BYTES = 2048;

export type PayloadValidation =
  | { ok: true; value: string | null }
  | { ok: false; error: string };

export function validateEntityPayload(input: unknown): PayloadValidation {
  if (input === undefined || input === null) return { ok: true, value: null };
  let obj: unknown = input;
  if (typeof input === "string") {
    try {
      obj = JSON.parse(input);
    } catch {
      return { ok: false, error: "payload must be a valid JSON object" };
    }
  }
  if (typeof obj !== "object" || obj === null || Array.isArray(obj)) {
    return { ok: false, error: "payload must be a JSON object" };
  }
  let serialized: string;
  try {
    serialized = JSON.stringify(obj);
  } catch {
    return { ok: false, error: "payload must be serializable to JSON" };
  }
  if (Buffer.byteLength(serialized, "utf8") > PAYLOAD_MAX_BYTES) {
    return { ok: false, error: `payload exceeds ${PAYLOAD_MAX_BYTES} bytes` };
  }
  return { ok: true, value: serialized };
}

export async function getAllEntities(): Promise<Entity[]> {
  const db = await getDb();
  const rows = await db.select().from(entitiesTable).orderBy(asc(entitiesTable.id));
  return rows.map(rowToEntity);
}

export async function getEntity(id: number): Promise<Entity | null> {
  const db = await getDb();
  const rows = await db.select().from(entitiesTable).where(eq(entitiesTable.id, id)).limit(1);
  return rows.length ? rowToEntity(rows[0]) : null;
}

export async function createEntity(
  name: string,
  entityId: string,
  domain: string,
  service: string,
  payload: string | null = null,
): Promise<Entity> {
  const db = await getDb();
  await db.insert(entitiesTable).values({ name, entityId, domain, service, payload, createdAt: nowSql });
  const rows = await db.select().from(entitiesTable).where(eq(entitiesTable.entityId, entityId)).limit(1);
  return rowToEntity(rows[0]);
}

/** B10: set (or clear, with null) the optional service-call payload. */
export async function updateEntityPayload(id: number, payload: string | null): Promise<void> {
  const db = await getDb();
  await db.update(entitiesTable).set({ payload }).where(eq(entitiesTable.id, id));
}

export async function updateEntityName(id: number, name: string): Promise<void> {
  const db = await getDb();
  await db.update(entitiesTable).set({ name }).where(eq(entitiesTable.id, id));
}

export async function deleteEntity(id: number): Promise<void> {
  const db = await getDb();
  const { guestEntitiesTable } = await import("./connection");
  await db.delete(guestEntitiesTable).where(eq(guestEntitiesTable.entityId, id));
  await db.delete(entitiesTable).where(eq(entitiesTable.id, id));
}
