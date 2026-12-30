import { and, desc, eq, sql } from "drizzle-orm";
import { adminAuditLogTable, getDb } from "./connection";

/**
 * Phase 1A admin audit log: one row per successful administrative mutation.
 * The actor is the admin session (`session`/`ingress`) or the API token
 * (id + label + scope — NEVER the token plaintext or its hash). `details`
 * holds a redacted JSON diff: field names with before/after values for
 * non-secret fields only.
 *
 * Redaction is enforced here (defence in depth on top of the cores, which
 * already build secret-free diffs): keys matching password/token/secret/hash
 * (except the boolean `hasPassword`) are dropped at any depth, credential-
 * shaped strings are dropped, and exact geo coordinates are coarsened to
 * ~1 km (2 decimals). The guest cores additionally record geo as an
 * off/on mode change instead of coordinates at all.
 */

export type AuditActorKind = "admin_session" | "api_token" | "guest_polling";

export interface AuditActor {
  kind: AuditActorKind;
  /** Session kind (`session`/`ingress`), the API token id as a string, or
   *  `request:<id>` for guest-polling actions (Phase 4B cancel). */
  id: string;
  /** Token label (api_token) or session kind repeated for display. */
  label?: string | null;
  /** Token scope (`read`/`write`) for api_token actors; null for sessions. */
  scope?: string | null;
  ip?: string | null;
}

export interface AdminAuditEntry {
  id: number;
  actorKind: AuditActorKind;
  actorId: string;
  actorLabel: string | null;
  actorScope: string | null;
  action: string;
  entityKind: string;
  entityRef: string;
  /** Redacted diff object (parsed) or null. Stored as JSON text. */
  details: Record<string, unknown> | null;
  ip: string | null;
  createdAt: string;
}

const SECRET_KEY_RE = /password|passwd|token|secret|hash|devicekey/i;

function sanitizeValue(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(sanitizeValue);
  if (value && typeof value === "object") {
    const out: Record<string, unknown> = {};
    for (const [key, v] of Object.entries(value as Record<string, unknown>)) {
      if (key !== "hasPassword" && SECRET_KEY_RE.test(key)) continue;
      if ((key === "geoLat" || key === "geoLng") && typeof v === "number" && Number.isFinite(v)) {
        // Coarsen exact coordinates to ~1 km; cores normally store only the
        // geo on/off mode, so this is a backstop.
        out[key] = Math.round(v * 100) / 100;
        continue;
      }
      out[key] = sanitizeValue(v);
    }
    return out;
  }
  if (typeof value === "string" && /^(scrypt\$|gz_)/.test(value)) return "[redacted]";
  return value;
}

export function sanitizeAuditDetails(details: unknown): Record<string, unknown> | null {
  if (details === null || details === undefined) return null;
  const clean = sanitizeValue(details);
  return clean && typeof clean === "object" && !Array.isArray(clean) ? (clean as Record<string, unknown>) : null;
}

function cleanIp(ip: string | null | undefined): string | null {
  const t = typeof ip === "string" ? ip.trim() : "";
  return t && t !== "unknown" ? t : null;
}

export async function recordAdminAudit(params: {
  actor: AuditActor;
  action: string;
  entityKind: string;
  entityRef: string;
  details?: unknown;
  ip?: string | null;
}): Promise<void> {
  const db = await getDb();
  const details = sanitizeAuditDetails(params.details);
  await db.insert(adminAuditLogTable).values({
    actorKind: params.actor.kind,
    actorId: String(params.actor.id),
    actorLabel: params.actor.label ?? null,
    actorScope: params.actor.scope ?? null,
    action: params.action,
    entityKind: params.entityKind,
    entityRef: params.entityRef,
    details: details ? JSON.stringify(details) : null,
    ip: cleanIp(params.ip ?? params.actor.ip),
  });
}

export interface AdminAuditFilters {
  action?: string | null;
  entityKind?: string | null;
  entityRef?: string | null;
  actorKind?: string | null;
  actorId?: string | null;
}

function buildAuditWhere(filters: AdminAuditFilters) {
  const conds = [];
  if (filters.action) conds.push(eq(adminAuditLogTable.action, filters.action));
  if (filters.entityKind) conds.push(eq(adminAuditLogTable.entityKind, filters.entityKind));
  if (filters.entityRef) conds.push(eq(adminAuditLogTable.entityRef, filters.entityRef));
  if (filters.actorKind) conds.push(eq(adminAuditLogTable.actorKind, filters.actorKind));
  if (filters.actorId) conds.push(eq(adminAuditLogTable.actorId, String(filters.actorId)));
  return conds.length > 0 ? and(...conds) : undefined;
}

function rowToEntry(row: any): AdminAuditEntry {
  let details: Record<string, unknown> | null = null;
  const raw = row.details ?? null;
  if (typeof raw === "string" && raw.trim() !== "") {
    try {
      const parsed = JSON.parse(raw);
      if (parsed && typeof parsed === "object" && !Array.isArray(parsed)) details = parsed;
    } catch {
      details = null;
    }
  } else if (raw && typeof raw === "object") {
    details = raw as Record<string, unknown>;
  }
  const kindRaw = String(row.actorKind ?? row.actor_kind ?? "");
  return {
    id: Number(row.id),
    actorKind: kindRaw === "api_token" || kindRaw === "guest_polling" ? kindRaw : "admin_session",
    actorId: String(row.actorId ?? row.actor_id ?? ""),
    actorLabel: row.actorLabel ?? row.actor_label ?? null,
    actorScope: row.actorScope ?? row.actor_scope ?? null,
    action: String(row.action ?? ""),
    entityKind: String(row.entityKind ?? row.entity_kind ?? ""),
    entityRef: String(row.entityRef ?? row.entity_ref ?? ""),
    details,
    ip: row.ip ?? null,
    createdAt: row.createdAt ?? row.created_at ?? "",
  };
}

export async function listAdminAudit(
  filters: AdminAuditFilters,
  limit: number,
  offset: number = 0,
): Promise<AdminAuditEntry[]> {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(500, Math.floor(limit) || 100));
  const safeOffset = Math.max(0, Math.floor(offset) || 0);
  let q = db.select().from(adminAuditLogTable);
  const where = buildAuditWhere(filters);
  if (where) q = q.where(where);
  const rows = await q
    .orderBy(desc(adminAuditLogTable.createdAt), desc(adminAuditLogTable.id))
    .limit(safeLimit)
    .offset(safeOffset);
  return rows.map(rowToEntry);
}

export async function countAdminAudit(filters: AdminAuditFilters): Promise<number> {
  const db = await getDb();
  let q = db.select({ total: sql<number>`count(*)` }).from(adminAuditLogTable);
  const where = buildAuditWhere(filters);
  if (where) q = q.where(where);
  const rows = await q;
  return Number(rows[0]?.total ?? 0);
}
