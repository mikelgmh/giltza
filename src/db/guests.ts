import { and, asc, eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getDb, entitiesTable, guestsTable, guestDevicesTable, guestEntitiesTable, nowSql } from "./connection";
import { logAccess } from "./access-log";

export type GuestScheduleMode = "once" | "daily" | "weekdays" | "custom";

export interface GuestSchedule {
  mode: GuestScheduleMode;
  startDate?: string | null;
  startTime?: string | null;
  endDate?: string | null;
  endTime?: string | null;
  /** Days of week, 0 = Monday .. 6 = Sunday (only for mode 'custom') */
  days?: number[];
}

export type GuestExpiryPreset = "24h" | "today22" | "7d" | "permanent" | "custom";

export interface Guest {
  slug: string;
  name: string;
  relation: string;
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: GuestExpiryPreset | null;
  schedule: GuestSchedule | null;
  active: number;
  createdAt: string;
  updatedAt: string;
}

export interface GuestEntityInfo {
  id: number;
  name: string;
  entityId: string;
  domain: string;
  service: string;
}

export interface GuestDevice {
  id: number;
  guestSlug: string;
  deviceHash: string;
  label: string | null;
  createdAt: string;
}

export interface CreateGuestParams {
  name: string;
  relation?: string;
  expiresAt?: string | null;
  expiresLabel?: string | null;
  expiryPreset?: GuestExpiryPreset | null;
  schedule?: GuestSchedule | null;
  active?: boolean | number;
}

function parseSchedule(raw: unknown): GuestSchedule | null {
  if (!raw) return null;
  if (typeof raw === "object") return raw as GuestSchedule;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as GuestSchedule) : null;
    } catch {
      return null;
    }
  }
  return null;
}

function rowToGuest(row: any): Guest {
  return {
    slug: row.slug,
    name: row.name,
    relation: row.relation,
    expiresAt: row.expiresAt ?? null,
    expiresLabel: row.expiresLabel,
    expiryPreset: (row.expiryPreset ?? null) as GuestExpiryPreset | null,
    schedule: parseSchedule(row.schedule),
    active: row.active,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
  };
}

/** URL-safe slug: lowercase, no accents (ñ → n), `${normalized}-${random4}` */
export function generateGuestSlug(name: string): string {
  const normalized =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "invitado";
  const alphabet = "abcdefghijklmnopqrstuvwxyz0123456789";
  let suffix = "";
  for (let i = 0; i < 4; i++) {
    suffix += alphabet[Math.floor(Math.random() * alphabet.length)];
  }
  return `${normalized}-${suffix}`;
}

export function hashDeviceKey(deviceKey: string): string {
  return createHash("sha256").update(deviceKey).digest("hex");
}

export async function createGuest(params: CreateGuestParams): Promise<Guest> {
  const db = await getDb();
  let slug = generateGuestSlug(params.name);
  // Regenerate on collision (slug is the PK)
  for (let i = 0; i < 5; i++) {
    const existing = await db.select().from(guestsTable).where(eq(guestsTable.slug, slug)).limit(1);
    if (existing.length === 0) break;
    slug = generateGuestSlug(params.name);
  }
  const relation = params.relation ?? "Visita";
  const expiresAt = params.expiresAt ?? null;
  const expiresLabel = params.expiresLabel ?? (expiresAt ? "En 24 horas" : "Permanente");
  const expiryPreset = params.expiryPreset ?? null;
  const schedule = params.schedule ? JSON.stringify(params.schedule) : null;
  const active = params.active === undefined ? 1 : params.active ? 1 : 0;
  await db.insert(guestsTable).values({
    slug,
    name: params.name,
    relation,
    expiresAt,
    expiresLabel,
    expiryPreset,
    schedule,
    active,
    createdAt: nowSql,
    updatedAt: nowSql,
  });
  const created = await getGuestBySlug(slug);
  if (!created) throw new Error(`Failed to create guest ${slug}`);
  return created;
}

export async function getGuestBySlug(slug: string): Promise<Guest | null> {
  const db = await getDb();
  const rows = await db.select().from(guestsTable).where(eq(guestsTable.slug, slug)).limit(1);
  return rows.length ? rowToGuest(rows[0]) : null;
}

export async function listGuests(): Promise<Guest[]> {
  const db = await getDb();
  const rows = await db.select().from(guestsTable).orderBy(asc(guestsTable.createdAt));
  return rows.map(rowToGuest);
}

export async function setGuestActive(slug: string, active: boolean): Promise<void> {
  const db = await getDb();
  await db
    .update(guestsTable)
    .set({ active: active ? 1 : 0, updatedAt: nowSql })
    .where(eq(guestsTable.slug, slug));
}

export interface UpdateGuestPatch {
  name?: string;
  relation?: string;
  expiresAt?: string | null;
  expiresLabel?: string | null;
  expiryPreset?: GuestExpiryPreset | null;
  schedule?: GuestSchedule | null;
  active?: boolean | number;
}

export async function updateGuest(slug: string, patch: UpdateGuestPatch): Promise<void> {
  const db = await getDb();
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.relation !== undefined) set.relation = patch.relation;
  if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
  if (patch.expiresLabel !== undefined) set.expiresLabel = patch.expiresLabel;
  if (patch.expiryPreset !== undefined) set.expiryPreset = patch.expiryPreset;
  if (patch.schedule !== undefined) set.schedule = patch.schedule ? JSON.stringify(patch.schedule) : null;
  if (patch.active !== undefined) set.active = patch.active ? 1 : 0;
  if (Object.keys(set).length === 0) return;
  set.updatedAt = nowSql;
  await db.update(guestsTable).set(set).where(eq(guestsTable.slug, slug));
}

export async function setGuestEntities(guestSlug: string, entityIds: number[]): Promise<void> {
  const db = await getDb();
  await db.delete(guestEntitiesTable).where(eq(guestEntitiesTable.guestSlug, guestSlug));
  if (entityIds.length > 0) {
    await db.insert(guestEntitiesTable).values(entityIds.map((entityId) => ({ guestSlug, entityId })));
  }
}

export async function deleteGuest(slug: string): Promise<void> {
  const db = await getDb();
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, slug));
  await db.delete(guestEntitiesTable).where(eq(guestEntitiesTable.guestSlug, slug));
  await db.delete(guestsTable).where(eq(guestsTable.slug, slug));
}

/**
 * Rotates a guest link: mints a fresh unique slug and moves the grants
 * (`guest_entities`) to it. Device bindings are intentionally NOT moved:
 * the browser key lives under the old slug in localStorage, so a moved
 * binding could never match again. The new link binds once on its first
 * visit. The `access_log` history is deliberately left pointing at the old
 * slug (audit trail). Updates `updated_at` on the guest row. Returns the
 * guest under its new slug, or `null` when `oldSlug` does not exist.
 */
export async function regenerateGuestSlug(oldSlug: string): Promise<Guest | null> {
  const db = await getDb();
  const existing = await getGuestBySlug(oldSlug);
  if (!existing) return null;
  let newSlug = generateGuestSlug(existing.name);
  for (let i = 0; i < 5; i++) {
    const collision = await db.select().from(guestsTable).where(eq(guestsTable.slug, newSlug)).limit(1);
    if (collision.length === 0) break;
    newSlug = generateGuestSlug(existing.name);
  }
  await db
    .update(guestsTable)
    .set({ slug: newSlug, updatedAt: nowSql })
    .where(eq(guestsTable.slug, oldSlug));
  await db
    .update(guestEntitiesTable)
    .set({ guestSlug: newSlug })
    .where(eq(guestEntitiesTable.guestSlug, oldSlug));
  // Device bindings are NOT carried over on purpose: the browser key lives
  // under the old slug in localStorage, so a moved binding could never match
  // again and the new link would look "already linked" forever. The new link
  // binds once on its first visit instead.
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, oldSlug));
  return getGuestBySlug(newSlug);
}

export async function grantGuestEntity(guestSlug: string, entityId: number): Promise<void> {
  const db = await getDb();
  const existing = await db
    .select()
    .from(guestEntitiesTable)
    .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(guestEntitiesTable).values({ guestSlug, entityId });
  }
}

export async function revokeGuestEntity(guestSlug: string, entityId: number): Promise<void> {
  const db = await getDb();
  await db
    .delete(guestEntitiesTable)
    .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)));
}

export async function getGuestEntities(guestSlug: string): Promise<GuestEntityInfo[]> {
  const db = await getDb();
  const rows = await db
    .select({
      id: entitiesTable.id,
      name: entitiesTable.name,
      entityId: entitiesTable.entityId,
      domain: entitiesTable.domain,
      service: entitiesTable.service,
    })
    .from(guestEntitiesTable)
    .innerJoin(entitiesTable, eq(guestEntitiesTable.entityId, entitiesTable.id))
    .where(eq(guestEntitiesTable.guestSlug, guestSlug));
  return rows;
}

export async function registerDevice(guestSlug: string, deviceKey: string, label?: string): Promise<GuestDevice> {
  const db = await getDb();
  const deviceHash = hashDeviceKey(deviceKey);
  const existing = await db
    .select()
    .from(guestDevicesTable)
    .where(and(eq(guestDevicesTable.guestSlug, guestSlug), eq(guestDevicesTable.deviceHash, deviceHash)))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(guestDevicesTable).values({ guestSlug, deviceHash, label: label ?? null });
  }
  const rows = await db
    .select()
    .from(guestDevicesTable)
    .where(and(eq(guestDevicesTable.guestSlug, guestSlug), eq(guestDevicesTable.deviceHash, deviceHash)))
    .limit(1);
  return rows[0];
}

export async function isDeviceRegistered(guestSlug: string, deviceKey: string): Promise<boolean> {
  const db = await getDb();
  const deviceHash = hashDeviceKey(deviceKey);
  const rows = await db
    .select()
    .from(guestDevicesTable)
    .where(and(eq(guestDevicesTable.guestSlug, guestSlug), eq(guestDevicesTable.deviceHash, deviceHash)))
    .limit(1);
  return rows.length > 0;
}

export async function countGuestDevices(guestSlug: string): Promise<number> {
  const db = await getDb();
  const rows = await db
    .select({ id: guestDevicesTable.id })
    .from(guestDevicesTable)
    .where(eq(guestDevicesTable.guestSlug, guestSlug));
  return rows.length;
}

/** Removes ALL device bindings for a guest (admin recovery: allows a fresh first bind). */
export async function unlinkGuestDevices(guestSlug: string): Promise<number> {
  const db = await getDb();
  const existing = await db
    .select({ id: guestDevicesTable.id })
    .from(guestDevicesTable)
    .where(eq(guestDevicesTable.guestSlug, guestSlug));
  if (existing.length === 0) return 0;
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, guestSlug));
  return existing.length;
}

export async function logGuestAccess(params: {
  guestSlug: string;
  entityId: string;
  success: boolean;
  ip?: string | null;
}): Promise<void> {
  await logAccess({
    userId: null,
    entityId: params.entityId,
    success: params.success,
    ip: params.ip ?? null,
    guestSlug: params.guestSlug,
  });
}

// ── Schedule / validity ──

function parseDbDatetime(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseTimeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** True if `minutes` falls in [start, end]; supports overnight ranges (e.g. 22:00–06:00) */
function inTimeWindow(start: number | null, end: number | null, minutes: number): boolean {
  if (start === null || end === null) return true;
  if (start <= end) return minutes >= start && minutes <= end;
  return minutes >= start || minutes <= end;
}

function buildDateTime(date: string | null | undefined, time: string | null | undefined, fallbackTime: string): Date | null {
  if (!date) return null;
  const d = new Date(`${date}T${time ?? fallbackTime}`);
  return Number.isNaN(d.getTime()) ? null : d;
}

type GuestLike = {
  active?: unknown;
  expiresAt?: string | null;
  expires_at?: string | null;
  schedule?: GuestSchedule | string | null;
};

/**
 * Validity rules:
 * - inactive → false
 * - expires_at set and now > expires_at → false
 * - mode 'once' → now within [start, end]
 * - mode 'daily' → current time within [startTime, endTime]
 * - mode 'weekdays' → Mon–Fri + time window
 * - mode 'custom' → day in days (0 = Monday .. 6 = Sunday) + time window
 * - no expires_at and no schedule (permanent) → true
 */
export function isGuestAccessValid(guest: GuestLike, now: Date = new Date()): boolean {
  const g = guest as any;
  const active = g.active;
  if (!active) return false;

  const expiresAt: string | null = g.expiresAt ?? g.expires_at ?? null;
  if (expiresAt) {
    const exp = parseDbDatetime(expiresAt);
    if (!exp || now > exp) return false;
  }

  const schedule = parseSchedule(g.schedule);
  if (!schedule) return true;

  const startMin = parseTimeToMinutes(schedule.startTime);
  const endMin = parseTimeToMinutes(schedule.endTime);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  switch (schedule.mode) {
    case "once": {
      const start = buildDateTime(schedule.startDate, schedule.startTime, "00:00:00");
      const end = buildDateTime(schedule.endDate ?? schedule.startDate, schedule.endTime, "23:59:59");
      if (start && now < start) return false;
      if (end && now > end) return false;
      return true;
    }
    case "daily":
      return inTimeWindow(startMin, endMin, nowMinutes);
    case "weekdays": {
      const jsDay = now.getDay(); // 0 = Sunday .. 6 = Saturday
      if (jsDay < 1 || jsDay > 5) return false;
      return inTimeWindow(startMin, endMin, nowMinutes);
    }
    case "custom": {
      if (!Array.isArray(schedule.days) || schedule.days.length === 0) return false;
      const mondayBased = (now.getDay() + 6) % 7; // 0 = Monday .. 6 = Sunday
      if (!schedule.days.includes(mondayBased)) return false;
      return inTimeWindow(startMin, endMin, nowMinutes);
    }
    default:
      return true;
  }
}
