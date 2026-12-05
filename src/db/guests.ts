import { and, asc, eq } from "drizzle-orm";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getDb, entitiesTable, guestsTable, guestDevicesTable, guestEntitiesTable, nowSql } from "./connection";
import { logAccess } from "./access-log";
import { isStrongGuestPassword } from "@/shared/guest-password";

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
  allowMultiDevice: number;
  hasPassword: boolean;
  geoLat: number | null;
  geoLng: number | null;
  geoRadiusM: number | null;
  hasGeo: boolean;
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
  ip: string | null;
  userAgent: string | null;
  createdAt: string;
}

export interface RegisterDeviceOpts {
  label?: string | null;
  ip?: string | null;
  userAgent?: string | null;
}

export interface CreateGuestParams {
  name: string;
  relation?: string;
  expiresAt?: string | null;
  expiresLabel?: string | null;
  expiryPreset?: GuestExpiryPreset | null;
  schedule?: GuestSchedule | null;
  active?: boolean | number;
  allowMultiDevice?: boolean | number;
  passwordHash?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoRadiusM?: number | null;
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
  const allowRaw = row.allowMultiDevice ?? row.allow_multi_device ?? 0;
  const hashRaw = row.passwordHash ?? row.password_hash ?? null;
  const geoLatRaw = row.geoLat ?? row.geo_lat ?? null;
  const geoLngRaw = row.geoLng ?? row.geo_lng ?? null;
  const geoRadiusRaw = row.geoRadiusM ?? row.geo_radius_m ?? null;
  const geoLat = typeof geoLatRaw === "number" ? geoLatRaw : geoLatRaw != null ? Number(geoLatRaw) : null;
  const geoLng = typeof geoLngRaw === "number" ? geoLngRaw : geoLngRaw != null ? Number(geoLngRaw) : null;
  const geoRadiusM = geoRadiusRaw != null ? Number(geoRadiusRaw) : null;
  const geoOk =
    typeof geoLat === "number" && Number.isFinite(geoLat) &&
    typeof geoLng === "number" && Number.isFinite(geoLng) &&
    typeof geoRadiusM === "number" && Number.isFinite(geoRadiusM);
  return {
    slug: row.slug,
    name: row.name,
    relation: row.relation,
    expiresAt: row.expiresAt ?? null,
    expiresLabel: row.expiresLabel,
    expiryPreset: (row.expiryPreset ?? null) as GuestExpiryPreset | null,
    schedule: parseSchedule(row.schedule),
    active: row.active,
    allowMultiDevice: allowRaw ? 1 : 0,
    hasPassword: typeof hashRaw === "string" && hashRaw.length > 0,
    geoLat: geoOk ? geoLat : null,
    geoLng: geoOk ? geoLng : null,
    geoRadiusM: geoOk ? geoRadiusM : null,
    hasGeo: geoOk,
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

// ── Multi-device password (scrypt, nunca plaintext) ──

export function hashGuestPassword(password: string): string {
  if (!isStrongGuestPassword(password)) throw new Error("weak password");
  const salt = randomBytes(16);
  const hash = scryptSync(password, salt, 32, { N: 16384, r: 8, p: 1 });
  return `scrypt$16384$8$1$${salt.toString("hex")}$${hash.toString("hex")}`;
}

export function verifyGuestPassword(password: string, stored: string | null | undefined): boolean {
  try {
    if (!password || !stored || typeof stored !== "string") return false;
    const parts = stored.split("$");
    if (parts.length !== 6 || parts[0] !== "scrypt") return false;
    const N = Number(parts[1]);
    const r = Number(parts[2]);
    const p = Number(parts[3]);
    const salt = Buffer.from(parts[4] ?? "", "hex");
    const expected = Buffer.from(parts[5] ?? "", "hex");
    if (!salt.length || !expected.length) return false;
    const actual = scryptSync(password, salt, expected.length, { N, r, p });
    if (actual.length !== expected.length) return false;
    return timingSafeEqual(actual, expected);
  } catch {
    return false;
  }
}

export async function getGuestPasswordHash(slug: string): Promise<string | null> {
  const db = await getDb();
  const rows = await db.select().from(guestsTable).where(eq(guestsTable.slug, slug)).limit(1);
  if (!rows.length) return null;
  const raw = (rows[0] as any).passwordHash ?? (rows[0] as any).password_hash ?? null;
  return typeof raw === "string" && raw.length > 0 ? raw : null;
}

export async function setGuestPasswordHash(slug: string, hash: string | null): Promise<void> {
  const db = await getDb();
  await db
    .update(guestsTable)
    .set({ passwordHash: hash, updatedAt: nowSql })
    .where(eq(guestsTable.slug, slug));
}

export async function setGuestMultiDevice(slug: string, allow: boolean): Promise<void> {
  const db = await getDb();
  await db
    .update(guestsTable)
    .set({ allowMultiDevice: allow ? 1 : 0, updatedAt: nowSql })
    .where(eq(guestsTable.slug, slug));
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
  const allowMultiDevice = params.allowMultiDevice ? 1 : 0;
  const passwordHash = params.passwordHash ?? null;
  const geoLat = params.geoLat ?? null;
  const geoLng = params.geoLng ?? null;
  const geoRadiusM = params.geoRadiusM ?? null;
  await db.insert(guestsTable).values({
    slug,
    name: params.name,
    relation,
    expiresAt,
    expiresLabel,
    expiryPreset,
    schedule,
    active,
    allowMultiDevice,
    passwordHash,
    geoLat,
    geoLng,
    geoRadiusM,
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
  allowMultiDevice?: boolean | number;
  passwordHash?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoRadiusM?: number | null;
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
  if (patch.allowMultiDevice !== undefined) set.allowMultiDevice = patch.allowMultiDevice ? 1 : 0;
  if (patch.passwordHash !== undefined) set.passwordHash = patch.passwordHash;
  if (patch.geoLat !== undefined) set.geoLat = patch.geoLat;
  if (patch.geoLng !== undefined) set.geoLng = patch.geoLng;
  if (patch.geoRadiusM !== undefined) set.geoRadiusM = patch.geoRadiusM;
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

export async function registerDevice(
  guestSlug: string,
  deviceKey: string,
  opts?: RegisterDeviceOpts | string | null,
): Promise<GuestDevice> {
  const db = await getDb();
  const deviceHash = hashDeviceKey(deviceKey);
  const label = typeof opts === "string" ? opts : (opts?.label ?? null);
  const ip = typeof opts === "string" ? null : (opts?.ip ?? null);
  const userAgent = typeof opts === "string" ? null : (opts?.userAgent ?? null);
  const existing = await db
    .select()
    .from(guestDevicesTable)
    .where(and(eq(guestDevicesTable.guestSlug, guestSlug), eq(guestDevicesTable.deviceHash, deviceHash)))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(guestDevicesTable).values({
      guestSlug,
      deviceHash,
      label,
      ip,
      userAgent,
    });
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
