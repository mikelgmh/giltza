import { and, asc, eq, sql } from "drizzle-orm";
import { createHash, randomBytes, scryptSync, timingSafeEqual } from "node:crypto";
import { getDb, entitiesTable, guestsTable, guestDevicesTable, guestCredentialsTable, guestEntitiesTable, openIdempotencyTable, openRequestsTable, nowSql } from "./connection";
import { logAccess } from "./access-log";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { parseStoredApprovalNotifyServices, encodeApprovalNotifyServices } from "@/shared/ha-client";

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
  /** Optional recipient for automatic access emails; null = never send mail. */
  email: string | null;
  relation: string;
  expiresAt: string | null;
  expiresLabel: string;
  expiryPreset: GuestExpiryPreset | null;
  schedule: GuestSchedule | null;
  active: number;
  allowMultiDevice: number;
  requirePasskey: boolean;
  /** Effective only with requirePasskey: every opening needs an assertion. */
  requirePasskeyToOpen: boolean;
  /** Approval mode: guest taps create a pending request an admin approves. */
  requireApproval: boolean;
  /**
   * "domain/service" notify targets chosen for approval requests (max 10,
   * deduped). Stored in the legacy `approval_notify_service` TEXT column:
   * plain single value for one target, JSON array string for several —
   * pre-existing single-target rows read back as a one-element list.
   */
  approvalNotifyServices: string[];
  /** Legacy alias: first chosen target, or null (global/default target). */
  approvalNotifyService: string | null;
  hasPassword: boolean;
  geoLat: number | null;
  geoLng: number | null;
  geoRadiusM: number | null;
  hasGeo: boolean;
  /** When the current link was issued (creation/regeneration/custom/unlink): first-bind window anchor. */
  linkIssuedAt: string | null;
  createdAt: string;
  updatedAt: string;
}

export interface GuestEntityInfo {
  id: number;
  name: string;
  entityId: string;
  domain: string;
  service: string;
  /** NULL = unlimited */
  maxUses: number | null;
  uses: number;
  /** NULL = unlimited; computed after applying the reset window */
  remaining: number | null;
  /** NULL/none = never resets; daily/weekly roll the counter over */
  resetPolicy: ResetPolicy | null;
}

/** Local "YYYY-MM-DD" (device-local day boundary for daily resets). */
export function localDayString(d: Date = new Date()): string {
  const m = String(d.getMonth() + 1).padStart(2, "0");
  const day = String(d.getDate()).padStart(2, "0");
  return `${d.getFullYear()}-${m}-${day}`;
}

/** Local "YYYY-MM-DD" of the Monday of `d`'s week (weekly reset boundary). */
export function mondayString(d: Date = new Date()): string {
  const c = new Date(d);
  c.setDate(c.getDate() - ((c.getDay() + 6) % 7));
  return localDayString(c);
}

export type ResetPolicy = "none" | "daily" | "weekly";

/**
 * True when the reset window rolled over (counter must be treated as 0).
 * A set policy with no recorded date counts as stale (fresh window starts).
 */
export function isResetStale(
  resetPolicy: ResetPolicy | string | null | undefined,
  usesResetAt: string | null | undefined,
  now: Date = new Date(),
): boolean {
  if (!resetPolicy || resetPolicy === "none") return false;
  if (!usesResetAt) return true;
  if (resetPolicy === "daily") return usesResetAt < localDayString(now);
  if (resetPolicy === "weekly") return usesResetAt < mondayString(now);
  return false;
}

/** Uses actually counting against the limit right now (0 if the window rolled over). */
export function effectiveUses(
  uses: number,
  resetPolicy: ResetPolicy | string | null | undefined,
  usesResetAt: string | null | undefined,
  now: Date = new Date(),
): number {
  return isResetStale(resetPolicy, usesResetAt, now) ? 0 : uses;
}

/**
 * Per-entity usage limits contract (documented for POST/PUT /api/giltza/guests):
 * - `entityIds: number[]` keeps working as before and means "unlimited" for
 *   every granted entity (backwards compatible).
 * - Optional `entityLimits: Record<entityId, maxUses | null>` overrides the
 *   limit per entity: integer >= 1 = capped, null (or missing key) = unlimited.
 *   Keys must reference an id present in `entityIds` (POST) or in the final
 *   grant set (PUT). Anything else is rejected with 400 `invalid_body`.
 * - Optional `entityResets: Record<entityId, "daily" | "weekly" | null>`
 *   rolls the counter over: "daily" at local midnight, "weekly" on Monday
 *   00:00, null (or missing key) = never (the limit is a lifetime total).
 */
export interface GuestEntityGrant {
  entityId: number;
  maxUses?: number | null;
  resetPolicy?: ResetPolicy | null;
}

export function normalizeEntityGrants(
  entityIds: number[],
  entityLimits?: Record<string | number, number | null> | null,
  entityResets?: Record<string | number, ResetPolicy | null> | null,
): GuestEntityGrant[] {
  return entityIds.map((entityId) => ({
    entityId,
    maxUses: entityLimits?.[entityId] ?? null,
    resetPolicy: entityResets?.[entityId] ?? null,
  }));
}

export function validateEntityLimits(
  value: unknown,
): { ok: true; limits: Record<number, number | null> } | { ok: false } {
  if (value === undefined) return { ok: true, limits: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const limits: Record<number, number | null> = {};
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(rawKey)) return { ok: false };
    const id = Number(rawKey);
    if (!Number.isInteger(id)) return { ok: false };
    if (rawVal !== null && (!Number.isInteger(rawVal) || (rawVal as number) < 1)) {
      return { ok: false };
    }
    limits[id] = rawVal as number | null;
  }
  return { ok: true, limits };
}

export function validateEntityResets(
  value: unknown,
): { ok: true; resets: Record<number, ResetPolicy | null> } | { ok: false } {
  if (value === undefined) return { ok: true, resets: {} };
  if (!value || typeof value !== "object" || Array.isArray(value)) return { ok: false };
  const resets: Record<number, ResetPolicy | null> = {};
  for (const [rawKey, rawVal] of Object.entries(value as Record<string, unknown>)) {
    if (!/^\d+$/.test(rawKey)) return { ok: false };
    const id = Number(rawKey);
    if (!Number.isInteger(id)) return { ok: false };
    if (rawVal !== null && rawVal !== "daily" && rawVal !== "weekly") {
      return { ok: false };
    }
    resets[id] = rawVal as ResetPolicy | null;
  }
  return { ok: true, resets };
}

/**
 * T10: the one shared guest-schedule validator, used at save time by the
 * create core (`guest-api.ts`, behind console/v1 POST and MCP
 * `create_guest`), by the console PUT route, and at evaluation time by
 * `isGuestAccessValid`/`deriveGuestAccessStatus` (fail-closed: a stored
 * schedule that does not validate denies access instead of granting it).
 *
 * Rules mirror the evaluation model exactly, so every schedule this
 * accepts behaves exactly as it always did:
 * - `mode` must be one of once|daily|weekdays|custom (the closed enum
 *   OpenAPI already promises).
 * - A field that is present (non-null, non-empty) must be well-formed,
 *   even one the mode ignores (e.g. recurring start/end dates sent by the
 *   console form): dates are real `YYYY-MM-DD` calendar dates, times are
 *   24h `H:MM`/`HH:MM` (optional `:SS`, as the legacy parser accepted),
 *   days are integers 0-6 (0 = Monday).
 * - once: `startDate` is required; `endDate` defaults to `startDate` and
 *   missing times default to the day bounds (00:00:00 / 23:59:59), as
 *   evaluation has always done. The resulting end must be strictly
 *   after the start.
 * - daily/weekdays/custom: both times are required. No ordering rule:
 *   overnight windows (e.g. 22:00-06:00) are part of the model.
 * - custom: `days` is required and non-empty. (weekdays never required
 *   days server-side; the legacy shape without them stays valid.)
 * - null/absent schedule stays valid (permanent guest); unknown extra
 *   fields are tolerated for backwards compatibility.
 */
function scheduleFieldPresent(v: unknown): boolean {
  return v !== undefined && v !== null && !(typeof v === "string" && v.trim() === "");
}

function parseScheduleDateParts(value: unknown): { y: number; mo: number; d: number } | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(value);
  if (!m) return null;
  const y = Number(m[1]);
  const mo = Number(m[2]);
  const d = Number(m[3]);
  const dt = new Date(Date.UTC(y, mo - 1, d));
  return dt.getUTCFullYear() === y && dt.getUTCMonth() === mo - 1 && dt.getUTCDate() === d ? { y, mo, d } : null;
}

function parseScheduleTimeParts(value: unknown): { h: number; mi: number; s: number } | null {
  if (typeof value !== "string") return null;
  const m = /^(\d{1,2}):(\d{2})(?::(\d{2}))?$/.exec(value);
  if (!m) return null;
  const h = Number(m[1]);
  const mi = Number(m[2]);
  const s = m[3] === undefined ? 0 : Number(m[3]);
  return h <= 23 && mi <= 59 && s <= 59 ? { h, mi, s } : null;
}

function scheduleDateTimeValue(date: string, time: string): number {
  const d = parseScheduleDateParts(date)!;
  const t = parseScheduleTimeParts(time)!;
  return Date.UTC(d.y, d.mo - 1, d.d, t.h, t.mi, t.s);
}

export function validateGuestSchedule(
  value: unknown,
): { ok: true; schedule: GuestSchedule | null } | { ok: false; error: string } {
  if (value === undefined || value === null) return { ok: true, schedule: null };
  const fail = (error: string) => ({ ok: false as const, error });
  if (typeof value !== "object" || Array.isArray(value)) {
    return fail("Invalid schedule: expected an object with a mode, or null");
  }
  const s = value as Record<string, unknown>;
  const mode = s.mode;
  if (mode !== "once" && mode !== "daily" && mode !== "weekdays" && mode !== "custom") {
    return fail("Invalid schedule: mode must be one of once, daily, weekdays, custom");
  }
  if (scheduleFieldPresent(s.startDate) && !parseScheduleDateParts(s.startDate)) {
    return fail("Invalid schedule: startDate must be a valid YYYY-MM-DD date");
  }
  if (scheduleFieldPresent(s.endDate) && !parseScheduleDateParts(s.endDate)) {
    return fail("Invalid schedule: endDate must be a valid YYYY-MM-DD date");
  }
  if (scheduleFieldPresent(s.startTime) && !parseScheduleTimeParts(s.startTime)) {
    return fail("Invalid schedule: startTime must be a valid HH:MM time (00:00-23:59)");
  }
  if (scheduleFieldPresent(s.endTime) && !parseScheduleTimeParts(s.endTime)) {
    return fail("Invalid schedule: endTime must be a valid HH:MM time (00:00-23:59)");
  }
  if (scheduleFieldPresent(s.days) && (!Array.isArray(s.days) || s.days.some((d) => !Number.isInteger(d) || (d as number) < 0 || (d as number) > 6))) {
    return fail("Invalid schedule: days must be integers 0-6 (0 = Monday)");
  }
  if (mode === "once") {
    if (!scheduleFieldPresent(s.startDate)) {
      return fail("Invalid schedule: startDate is required for mode once");
    }
    const startDate = s.startDate as string;
    const start = scheduleDateTimeValue(startDate, scheduleFieldPresent(s.startTime) ? (s.startTime as string) : "00:00:00");
    const end = scheduleDateTimeValue(
      scheduleFieldPresent(s.endDate) ? (s.endDate as string) : startDate,
      scheduleFieldPresent(s.endTime) ? (s.endTime as string) : "23:59:59",
    );
    if (!(end > start)) {
      return fail("Invalid schedule: end must be after start for mode once");
    }
  } else {
    if (!scheduleFieldPresent(s.startTime)) {
      return fail(`Invalid schedule: startTime is required for mode ${mode}`);
    }
    if (!scheduleFieldPresent(s.endTime)) {
      return fail(`Invalid schedule: endTime is required for mode ${mode}`);
    }
    if (mode === "custom") {
      if (!scheduleFieldPresent(s.days)) {
        return fail("Invalid schedule: days is required for mode custom");
      }
      if ((s.days as unknown[]).length === 0) {
        return fail("Invalid schedule: days must not be empty for mode custom");
      }
    }
  }
  return { ok: true, schedule: value as GuestSchedule };
}

function toMaxUsesOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isInteger(n) ? n : null;
}

function toUsesCount(v: unknown): number {
  const n = Number(v);
  return Number.isInteger(n) && n >= 0 ? n : 0;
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
  /** Optional caller-chosen slug (personalised link); validated by the shared core. */
  slug?: string;
  name: string;
  email?: string | null;
  relation?: string;
  expiresAt?: string | null;
  expiresLabel?: string | null;
  expiryPreset?: GuestExpiryPreset | null;
  schedule?: GuestSchedule | null;
  active?: boolean | number;
  allowMultiDevice?: boolean | number;
  requirePasskey?: boolean | number;
  requirePasskeyToOpen?: boolean | number;
  requireApproval?: boolean | number;
  approvalNotifyService?: string | string[] | null;
  approvalNotifyServices?: string[] | string | null;
  passwordHash?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoRadiusM?: number | null;
}

/**
 * T10 fail-closed: a present-but-unparseable schedule (corrupt JSON text,
 * a JSON primitive, a non-object raw value) must not collapse to "no
 * schedule" (which would grant permanent access). It becomes a sentinel
 * invalid schedule instead, so evaluation denies it and the stored value
 * stays visible — and fixable — through the guest object. Falsy raw
 * (null/undefined/"") still means "no schedule", as before.
 */
function invalidStoredSchedule(): GuestSchedule {
  return { mode: "__invalid__" as GuestScheduleMode };
}

function parseSchedule(raw: unknown): GuestSchedule | null {
  if (!raw) return null;
  if (typeof raw === "object") return raw as GuestSchedule;
  if (typeof raw === "string") {
    try {
      const parsed = JSON.parse(raw);
      return parsed && typeof parsed === "object" ? (parsed as GuestSchedule) : invalidStoredSchedule();
    } catch {
      return invalidStoredSchedule();
    }
  }
  return invalidStoredSchedule();
}

function rowToGuest(row: any): Guest {
  const allowRaw = row.allowMultiDevice ?? row.allow_multi_device ?? 0;
  const passkeyRaw = row.requirePasskey ?? row.require_passkey ?? 0;
  const passkeyToOpenRaw = row.requirePasskeyToOpen ?? row.require_passkey_to_open ?? 0;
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
  const approvalNotifyServices = parseStoredApprovalNotifyServices(
    row.approvalNotifyServices ?? row.approval_notify_services ?? row.approvalNotifyService ?? row.approval_notify_service ?? null,
  );
  return {
    slug: row.slug,
    name: row.name,
    email: typeof (row.email ?? null) === "string" && (row.email as string).trim() !== "" ? (row.email as string) : null,
    relation: row.relation,
    expiresAt: row.expiresAt ?? null,
    expiresLabel: row.expiresLabel,
    expiryPreset: (row.expiryPreset ?? null) as GuestExpiryPreset | null,
    schedule: parseSchedule(row.schedule),
    active: row.active,
    allowMultiDevice: allowRaw ? 1 : 0,
    requirePasskey: Boolean(passkeyRaw),
    requirePasskeyToOpen: Boolean(passkeyRaw) && Boolean(passkeyToOpenRaw),
    requireApproval: Boolean(row.requireApproval ?? row.require_approval ?? 0),
    approvalNotifyServices,
    approvalNotifyService: approvalNotifyServices[0] ?? null,
    hasPassword: typeof hashRaw === "string" && hashRaw.length > 0,
    geoLat: geoOk ? geoLat : null,
    geoLng: geoOk ? geoLng : null,
    geoRadiusM: geoOk ? geoRadiusM : null,
    hasGeo: geoOk,
    createdAt: row.createdAt,
    updatedAt: row.updatedAt,
    linkIssuedAt: row.linkIssuedAt ?? row.link_issued_at ?? null,
  };
}

/**
 * URL-safe slug: readable name prefix + 128 bits of CSPRNG entropy.
 * The prefix is cosmetic (UX/audit); all unguessability comes from the
 * 16 random bytes (`randomBytes`, hex-encoded → 32 lowercase chars, still
 * matching /^[a-z0-9-]+$/). Existing links keep working — this only affects
 * newly created / regenerated slugs.
 */
export function generateGuestSlug(name: string): string {
  const normalized =
    name
      .toLowerCase()
      .normalize("NFD")
      .replace(/[\u0300-\u036f]/g, "")
      .replace(/[^a-z0-9]+/g, "-")
      .replace(/^-+|-+$/g, "") || "invitado";
  const suffix = randomBytes(16).toString("hex");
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

/**
 * Resolve the chosen approval notify targets from a create/patch params
 * object: the plural list wins when present, otherwise the legacy singular
 * field (string or list) is used. Tolerant (invalid entries dropped,
 * deduped, capped) — strict validation lives in the API layer
 * (`validateApprovalNotifyServices`); the DB layer only normalizes for
 * storage. Returns undefined when neither field is present.
 */
function resolveApprovalNotifyList(params: {
  approvalNotifyService?: string | string[] | null;
  approvalNotifyServices?: string[] | string | null;
}): string[] | undefined {
  if (params.approvalNotifyServices !== undefined) {
    return parseStoredApprovalNotifyServices(params.approvalNotifyServices);
  }
  if (params.approvalNotifyService !== undefined) {
    return parseStoredApprovalNotifyServices(params.approvalNotifyService);
  }
  return undefined;
}

export async function createGuest(params: CreateGuestParams): Promise<Guest> {
  const db = await getDb();
  let slug = params.slug ?? generateGuestSlug(params.name);
  // Regenerate on collision (slug is the PK); a caller-chosen slug is
  // pre-validated for uniqueness by the shared core.
  for (let i = 0; !params.slug && i < 5; i++) {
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
  const requirePasskey = params.requirePasskey ? 1 : 0;
  // Default: per-open verification follows the master switch unless the
  // caller explicitly turned it off (linking-only passkey mode).
  const requirePasskeyToOpen = requirePasskey && params.requirePasskeyToOpen !== false && params.requirePasskeyToOpen !== 0 ? 1 : 0;
  const requireApproval = params.requireApproval ? 1 : 0;
  // The chosen notify devices are only meaningful in approval mode: cleared
  // whenever the flag is off (stored choice never lingers ignored).
  const approvalNotifyService = requireApproval
    ? encodeApprovalNotifyServices(resolveApprovalNotifyList(params) ?? [])
    : null;
  const passwordHash = params.passwordHash ?? null;
  const geoLat = params.geoLat ?? null;
  const geoLng = params.geoLng ?? null;
  const geoRadiusM = params.geoRadiusM ?? null;
  await db.insert(guestsTable).values({
    slug,
    name: params.name,
    email: params.email ?? null,
    relation,
    expiresAt,
    expiresLabel,
    expiryPreset,
    schedule,
    active,
    allowMultiDevice,
    requirePasskey,
    requirePasskeyToOpen,
    requireApproval,
    approvalNotifyService,
    passwordHash,
    geoLat,
    geoLng,
    geoRadiusM,
    linkIssuedAt: nowSql,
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

export interface GuestListFilters {
  /** Case-insensitive substring over name (and slug when `includeSlug`). */
  q?: string;
  active?: boolean;
  /** Match slug as well as name. Callers must enable this only for scopes
   *  that already receive the slug (read projection must not leak it). */
  includeSlug?: boolean;
}

function escapeLike(s: string): string {
  return s.replace(/\\/g, "\\\\").replace(/%/g, "\\%").replace(/_/g, "\\_");
}

/** Phase 4A: same WHERE for page rows and total count. Order matches
 *  `listGuests` (created_at asc) so paging stitches back to the full list. */
function buildGuestListWhere(filters: GuestListFilters) {
  const conds = [];
  if (filters.active !== undefined) {
    conds.push(eq(guestsTable.active, filters.active ? 1 : 0));
  }
  const q = filters.q?.trim().toLowerCase();
  if (q) {
    const pattern = `%${escapeLike(q)}%`;
    conds.push(
      filters.includeSlug
        ? sql`(lower(name) LIKE ${pattern} ESCAPE '\\' OR lower(slug) LIKE ${pattern} ESCAPE '\\')`
        : sql`lower(name) LIKE ${pattern} ESCAPE '\\'`,
    );
  }
  return conds.length > 0 ? and(...conds) : undefined;
}

export async function listGuestsFiltered(filters: GuestListFilters, limit: number, offset: number): Promise<Guest[]> {
  const db = await getDb();
  let q = db.select().from(guestsTable);
  const where = buildGuestListWhere(filters);
  if (where) q = q.where(where);
  const rows = await q.orderBy(asc(guestsTable.createdAt)).limit(limit).offset(offset);
  return rows.map(rowToGuest);
}

/** All rows matching q/active (no paging): used when the `valid` filter is
 *  applied in JS, since validity (expiry+schedule) is computed there. */
export async function listGuestsMatching(filters: GuestListFilters): Promise<Guest[]> {
  const db = await getDb();
  let q = db.select().from(guestsTable);
  const where = buildGuestListWhere(filters);
  if (where) q = q.where(where);
  const rows = await q.orderBy(asc(guestsTable.createdAt));
  return rows.map(rowToGuest);
}

export async function countGuestsFiltered(filters: GuestListFilters): Promise<number> {
  const db = await getDb();
  let q = db.select({ total: sql<number>`count(*)` }).from(guestsTable);
  const where = buildGuestListWhere(filters);
  if (where) q = q.where(where);
  const rows = await q;
  return Number(rows[0]?.total ?? 0);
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
  email?: string | null;
  relation?: string;
  expiresAt?: string | null;
  expiresLabel?: string | null;
  expiryPreset?: GuestExpiryPreset | null;
  schedule?: GuestSchedule | null;
  active?: boolean | number;
  allowMultiDevice?: boolean | number;
  requirePasskey?: boolean | number;
  requirePasskeyToOpen?: boolean | number;
  requireApproval?: boolean | number;
  approvalNotifyService?: string | string[] | null;
  approvalNotifyServices?: string[] | string | null;
  passwordHash?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoRadiusM?: number | null;
}

export async function updateGuest(slug: string, patch: UpdateGuestPatch): Promise<void> {
  const db = await getDb();
  const set: Record<string, unknown> = {};
  if (patch.name !== undefined) set.name = patch.name;
  if (patch.email !== undefined) set.email = patch.email;
  if (patch.relation !== undefined) set.relation = patch.relation;
  if (patch.expiresAt !== undefined) set.expiresAt = patch.expiresAt;
  if (patch.expiresLabel !== undefined) set.expiresLabel = patch.expiresLabel;
  if (patch.expiryPreset !== undefined) set.expiryPreset = patch.expiryPreset;
  if (patch.schedule !== undefined) set.schedule = patch.schedule ? JSON.stringify(patch.schedule) : null;
  if (patch.active !== undefined) set.active = patch.active ? 1 : 0;
  if (patch.allowMultiDevice !== undefined) set.allowMultiDevice = patch.allowMultiDevice ? 1 : 0;
  if (patch.requirePasskey !== undefined) set.requirePasskey = patch.requirePasskey ? 1 : 0;
  if (patch.requirePasskeyToOpen !== undefined) set.requirePasskeyToOpen = patch.requirePasskeyToOpen ? 1 : 0;
  if (patch.requireApproval !== undefined) {
    set.requireApproval = patch.requireApproval ? 1 : 0;
    // Turning approval off clears the stored notify choices (not just ignored).
    if (!patch.requireApproval) set.approvalNotifyService = null;
  }
  const approvalNotifyList = resolveApprovalNotifyList(patch);
  if (approvalNotifyList !== undefined) {
    // A patch that turns approval off in the same call clears the whole
    // list, even when a list rides along in the same patch.
    set.approvalNotifyService =
      patch.requireApproval === false ? null : encodeApprovalNotifyServices(approvalNotifyList);
  }
  if (patch.passwordHash !== undefined) set.passwordHash = patch.passwordHash;
  if (patch.geoLat !== undefined) set.geoLat = patch.geoLat;
  if (patch.geoLng !== undefined) set.geoLng = patch.geoLng;
  if (patch.geoRadiusM !== undefined) set.geoRadiusM = patch.geoRadiusM;
  if (Object.keys(set).length === 0) return;
  set.updatedAt = nowSql;
  await db.update(guestsTable).set(set).where(eq(guestsTable.slug, slug));
}

export async function setGuestEntities(
  guestSlug: string,
  entityIds: number[] | GuestEntityGrant[],
): Promise<void> {
  const db = await getDb();
  const grants: GuestEntityGrant[] = Array.isArray(entityIds) && entityIds.length > 0 && typeof entityIds[0] === "object"
    ? (entityIds as GuestEntityGrant[])
    : (entityIds as number[]).map((entityId) =>
        typeof entityId === "object"
          ? (entityId as GuestEntityGrant)
          : { entityId: entityId as number, maxUses: null },
      );
  // Preserve current `uses` counters (and reset dates) for entities that
  // stay granted; removed entities lose their counter (fresh 0 if re-granted).
  // When the reset policy itself changes, stamp today so the current count
  // carries into the new window instead of being wiped or kept stale.
  let previous = new Map<number, { uses: number; resetPolicy: string | null; usesResetAt: string | null }>();
  try {
    const prev = await db
      .select({
        entityId: guestEntitiesTable.entityId,
        uses: guestEntitiesTable.uses,
        resetPolicy: guestEntitiesTable.resetPolicy,
        usesResetAt: guestEntitiesTable.usesResetAt,
      })
      .from(guestEntitiesTable)
      .where(eq(guestEntitiesTable.guestSlug, guestSlug));
    previous = new Map(
      prev.map((r: any) => [
        Number(r.entityId),
        {
          uses: toUsesCount(r.uses),
          resetPolicy: typeof r.resetPolicy === "string" ? r.resetPolicy : null,
          usesResetAt: typeof r.usesResetAt === "string" ? r.usesResetAt : null,
        },
      ]),
    );
  } catch {
    previous = new Map();
  }
  await db.delete(guestEntitiesTable).where(eq(guestEntitiesTable.guestSlug, guestSlug));
  if (grants.length > 0) {
    const today = localDayString();
    await db.insert(guestEntitiesTable).values(
      grants.map((g) => {
        const prev = previous.get(g.entityId);
        const resetPolicy = g.resetPolicy ?? null;
        const policyChanged = !!prev && (prev.resetPolicy ?? null) !== resetPolicy;
        return {
          guestSlug,
          entityId: g.entityId,
          maxUses: g.maxUses ?? null,
          resetPolicy,
          uses: prev?.uses ?? 0,
          usesResetAt: policyChanged ? today : (prev?.usesResetAt ?? null),
        };
      }),
    );
  }
}

/** Update only the per-entity limits/windows, preserving grants and `uses` counters. */
export async function setGuestEntityLimits(
  guestSlug: string,
  limits: Record<number, number | null>,
  resets: Record<number, ResetPolicy | null> = {},
): Promise<void> {
  const db = await getDb();
  const today = localDayString();
  const touched = new Set<number>();
  for (const [idRaw, maxUses] of Object.entries(limits)) {
    const entityId = Number(idRaw);
    touched.add(entityId);
    const resetPolicy = resets[entityId] ?? null;
    const patch: Record<string, unknown> = { maxUses: maxUses ?? null, resetPolicy };
    const current = await getGuestEntityGrantRaw(guestSlug, entityId);
    if (current && (current.resetPolicy ?? null) !== resetPolicy) {
      // A changed window starts counting today instead of inheriting a stale date.
      patch.usesResetAt = today;
    }
    await db
      .update(guestEntitiesTable)
      .set(patch)
      .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)));
  }
  for (const [idRaw, resetPolicy] of Object.entries(resets)) {
    const entityId = Number(idRaw);
    if (touched.has(entityId)) continue; // already handled above
    const current = await getGuestEntityGrantRaw(guestSlug, entityId);
    if (!current) continue; // not granted: ignore (PUT validates this first)
    const patch: Record<string, unknown> = { resetPolicy: resetPolicy ?? null };
    if ((current.resetPolicy ?? null) !== (resetPolicy ?? null)) {
      patch.usesResetAt = today;
    }
    await db
      .update(guestEntitiesTable)
      .set(patch)
      .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)));
  }
}

/**
 * Phase 2D: reset one grant counter to 0 and stamp today as `usesResetAt`
 * (the rollover policies in `isResetStale` then count from the fresh
 * window). Returns the effective uses before the reset (window-aware), or
 * null when the guest has no grant for that entity.
 */
export async function resetGuestEntityUses(guestSlug: string, entityDbId: number): Promise<number | null> {
  const grant = await getGuestEntityGrant(guestSlug, entityDbId);
  if (!grant) return null;
  const previous = effectiveUses(grant.uses, grant.resetPolicy, grant.usesResetAt);
  const db = await getDb();
  await db
    .update(guestEntitiesTable)
    .set({ uses: 0, usesResetAt: localDayString() })
    .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityDbId)));
  return previous;
}

export async function deleteGuest(slug: string): Promise<void> {
  const db = await getDb();
  // T18: drop any live idempotency records for this guest so a deleted
  // access can never replay a stored open result within the TTL window.
  await db.delete(openIdempotencyTable).where(eq(openIdempotencyTable.guestSlug, slug));
  await db.delete(openRequestsTable).where(eq(openRequestsTable.guestSlug, slug));
  await db.delete(guestCredentialsTable).where(eq(guestCredentialsTable.guestSlug, slug));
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
    .set({ slug: newSlug, updatedAt: nowSql, linkIssuedAt: nowSql })
    .where(eq(guestsTable.slug, oldSlug));
  await db
    .update(guestEntitiesTable)
    .set({ guestSlug: newSlug })
    .where(eq(guestEntitiesTable.guestSlug, oldSlug));
  await db.update(openRequestsTable).set({ guestSlug: newSlug }).where(eq(openRequestsTable.guestSlug, oldSlug));
  // Device bindings are NOT carried over on purpose: the browser key lives
  // under the old slug in localStorage, so a moved binding could never match
  // again and the new link would look "already linked" forever. The new link
  // binds once on its first visit instead.
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, oldSlug));
  await db.delete(guestCredentialsTable).where(eq(guestCredentialsTable.guestSlug, oldSlug));
  return getGuestBySlug(newSlug);
}

/**
 * Set a user-chosen slug (personalised link): same move as regenerate
 * (grants follow, bindings dropped, fresh first-bind window) with a
 * caller-chosen slug. Returns "taken" when another guest owns it, or
 * null when the source guest does not exist.
 */
export async function setGuestCustomSlug(oldSlug: string, newSlug: string): Promise<Guest | "taken" | null> {
  const db = await getDb();
  const existing = await getGuestBySlug(oldSlug);
  if (!existing) return null;
  if (newSlug !== oldSlug) {
    const collision = await db.select().from(guestsTable).where(eq(guestsTable.slug, newSlug)).limit(1);
    if (collision.length) return "taken";
  }
  await db
    .update(guestsTable)
    .set({ slug: newSlug, updatedAt: nowSql, linkIssuedAt: nowSql })
    .where(eq(guestsTable.slug, oldSlug));
  await db
    .update(guestEntitiesTable)
    .set({ guestSlug: newSlug })
    .where(eq(guestEntitiesTable.guestSlug, oldSlug));
  await db.update(openRequestsTable).set({ guestSlug: newSlug }).where(eq(openRequestsTable.guestSlug, oldSlug));
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, oldSlug));
  await db.delete(guestCredentialsTable).where(eq(guestCredentialsTable.guestSlug, oldSlug));
  return getGuestBySlug(newSlug);
}

export async function grantGuestEntity(
  guestSlug: string,
  entityId: number,
  maxUses: number | null = null,
): Promise<void> {
  const db = await getDb();
  const existing = await db
    .select()
    .from(guestEntitiesTable)
    .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)))
    .limit(1);
  if (existing.length === 0) {
    await db.insert(guestEntitiesTable).values({ guestSlug, entityId, maxUses: maxUses ?? null, uses: 0 });
  } else if (maxUses !== undefined) {
    await db
      .update(guestEntitiesTable)
      .set({ maxUses: maxUses ?? null })
      .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityId)));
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
      maxUses: guestEntitiesTable.maxUses,
      uses: guestEntitiesTable.uses,
      resetPolicy: guestEntitiesTable.resetPolicy,
      usesResetAt: guestEntitiesTable.usesResetAt,
    })
    .from(guestEntitiesTable)
    .innerJoin(entitiesTable, eq(guestEntitiesTable.entityId, entitiesTable.id))
    .where(eq(guestEntitiesTable.guestSlug, guestSlug));
  const now = new Date();
  return rows.map((r: any) => {
    const maxUses = toMaxUsesOrNull(r.maxUses ?? r.max_uses);
    const uses = toUsesCount(r.uses);
    const resetPolicy =
      r.resetPolicy === "daily" || r.resetPolicy === "weekly" ? (r.resetPolicy as ResetPolicy) : null;
    const usesResetAt = typeof r.usesResetAt === "string" ? r.usesResetAt : null;
    const effective = effectiveUses(uses, resetPolicy, usesResetAt, now);
    return {
      id: r.id,
      name: r.name,
      entityId: r.entityId,
      domain: r.domain,
      service: r.service,
      maxUses,
      uses,
      remaining: maxUses === null ? null : Math.max(0, maxUses - effective),
      resetPolicy,
    };
  });
}

/** Raw grant row (by internal entity id) with counters, or null if not granted. */
export async function getGuestEntityGrantRaw(
  guestSlug: string,
  entityDbId: number,
): Promise<{ maxUses: unknown; uses: unknown; resetPolicy: unknown; usesResetAt: unknown } | null> {
  const db = await getDb();
  const rows = await db
    .select({
      maxUses: guestEntitiesTable.maxUses,
      uses: guestEntitiesTable.uses,
      resetPolicy: guestEntitiesTable.resetPolicy,
      usesResetAt: guestEntitiesTable.usesResetAt,
    })
    .from(guestEntitiesTable)
    .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityDbId)))
    .limit(1);
  if (!rows.length) return null;
  const r = rows[0] as any;
  return { maxUses: r.maxUses, uses: r.uses, resetPolicy: r.resetPolicy, usesResetAt: r.usesResetAt };
}

export async function getGuestEntityGrant(
  guestSlug: string,
  entityDbId: number,
): Promise<{ maxUses: number | null; uses: number; resetPolicy: ResetPolicy | null; usesResetAt: string | null } | null> {
  const raw = await getGuestEntityGrantRaw(guestSlug, entityDbId);
  if (!raw) return null;
  const maxUses = toMaxUsesOrNull(raw.maxUses);
  const uses = toUsesCount(raw.uses);
  const resetPolicy =
    raw.resetPolicy === "daily" || raw.resetPolicy === "weekly" ? raw.resetPolicy : null;
  const usesResetAt = typeof raw.usesResetAt === "string" ? raw.usesResetAt : null;
  return { maxUses, uses, resetPolicy, usesResetAt };
}

export function isGrantExhausted(
  grant: { maxUses: number | null; uses: number; resetPolicy?: ResetPolicy | string | null; usesResetAt?: string | null } | null,
  now: Date = new Date(),
): boolean {
  if (!grant || grant.maxUses === null) return false;
  return effectiveUses(grant.uses, grant.resetPolicy ?? null, grant.usesResetAt ?? null, now) >= grant.maxUses;
}

/** Atomically-ish increment the `uses` counter (call only after a successful open). */
export async function incrementGuestEntityUses(guestSlug: string, entityDbId: number): Promise<void> {
  // Backwards-compatible wrapper: delegates to the centralized atomic
  // check-and-increment. A lost race (limit reached concurrently) simply
  // leaves the counter capped instead of overshooting.
  await consumeGuestEntityUse(guestSlug, entityDbId);
}

/**
 * Centralized atomic check-and-increment for per-entity use counters.
 *
 * The increment is conditional (`... WHERE max_uses IS NULL OR uses < max_uses`)
 * and executed as a single statement, so concurrent opens cannot overshoot
 * the limit by more than one actuation in the worst race (both pass the
 * pre-check, both actuate, only one wins the increment). "0 rows updated" is
 * reported as `exhausted` instead of silently overshooting.
 *
 * B11 scope: in the single-process add-on, open.ts additionally serializes
 * per guest+entity, so the concurrent twin never actuates at all (limit 1
 * => exactly one HA call). The margin above remains only ACROSS processes,
 * where that mutex cannot see the other process; the non-atomic fallback
 * below warns loudly instead of degrading silently.
 *
 * NOTE (future work): per-window resets (daily/weekly `uses` rollover) belong
 * HERE — this is the single choke point for consuming a use. Pass `now` (or a
 * window descriptor) and reset-before-consume atomically when that lands.
 * Do NOT implement resets anywhere else.
 */
export type ConsumeUseResult = "ok" | "exhausted" | "missing";

export async function consumeGuestEntityUse(
  guestSlug: string,
  entityDbId: number,
  opts?: { now?: Date },
): Promise<ConsumeUseResult> {
  const db = await getDb();
  const now = opts?.now ?? new Date();
  const current = await getGuestEntityGrant(guestSlug, entityDbId);
  if (!current) return "missing";
  if (isGrantExhausted(current, now)) return "exhausted";
  const today = localDayString(now);
  const monday = mondayString(now);
  const stale = sql`((reset_policy = 'daily' AND (uses_reset_at IS NULL OR uses_reset_at < ${today})) OR (reset_policy = 'weekly' AND (uses_reset_at IS NULL OR uses_reset_at < ${monday})))`;
  try {
    const updated = await db
      .update(guestEntitiesTable)
      .set({
        uses: sql`CASE WHEN ${stale} THEN 1 ELSE ${guestEntitiesTable.uses} + 1 END`,
        usesResetAt: sql`CASE WHEN reset_policy IN ('daily', 'weekly') THEN ${today} ELSE uses_reset_at END`,
      })
      .where(
        and(
          eq(guestEntitiesTable.guestSlug, guestSlug),
          eq(guestEntitiesTable.entityId, entityDbId),
          sql`(max_uses IS NULL OR uses < max_uses OR ${stale})`,
        ),
      )
      .returning({ uses: guestEntitiesTable.uses });
    return updated.length > 0 ? "ok" : "exhausted";
  } catch (e) {
    // Fallback for drivers without SQL expressions in SET / RETURNING:
    // read + write (non-atomic, same behaviour as before the hardening).
    // B11: this degradation must be VISIBLE, never silent — it reopens the
    // check-then-write race the atomic path exists to close.
    console.warn(
      `[db] WARNING: atomic consume failed (${e instanceof Error ? e.message : String(e)}); ` +
        `falling back to NON-ATOMIC read+write consume for ${guestSlug}/${entityDbId}. ` +
        `Concurrent opens may overshoot the use limit until the atomic path works again.`,
    );
    const fresh = await getGuestEntityGrant(guestSlug, entityDbId);
    if (!fresh) return "missing";
    if (isGrantExhausted(fresh, now)) return "exhausted";
    const eff = effectiveUses(fresh.uses, fresh.resetPolicy, fresh.usesResetAt, now);
    await db
      .update(guestEntitiesTable)
      .set({
        uses: eff + 1,
        ...(fresh.resetPolicy ? { usesResetAt: today } : {}),
      })
      .where(and(eq(guestEntitiesTable.guestSlug, guestSlug), eq(guestEntitiesTable.entityId, entityDbId)));
    return "ok";
  }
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
    try {
      await db.insert(guestDevicesTable).values({
        guestSlug,
        deviceHash,
        label,
        ip,
        userAgent,
      });
    } catch (e) {
      // T3: a concurrent same-key bind (e.g. from another process, outside
      // the per-slug in-process lock) can win the UNIQUE(guest_slug,
      // device_hash) race between the check above and this insert. That is
      // the idempotent already-bound case, not a 500: fall through and
      // return the winner's row below.
      const msg = `${e instanceof Error ? e.message : String(e)} ${(e as { code?: unknown; cause?: unknown })?.code ?? ""} ${((e as { cause?: unknown })?.cause instanceof Error ? ((e as { cause?: Error }).cause.message) : "")}`;
      if (!/unique|constraint|duplicate|23505/i.test(msg)) throw e;
    }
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

// ── WebAuthn credentials (passkey-protected accesses) ──
// Only public keys are stored (base64url COSE). In passkey mode a credential
// replaces the deviceKey binding entirely: possession of the private key +
// user verification per open is the authorization.

export interface GuestCredential {
  id: number;
  guestSlug: string;
  credentialId: string;
  publicKey: string;
  counter: number;
  transports: string[] | null;
  /** "singleDevice" | "multiDevice" (synced passkey) per registration flags. */
  deviceType: string | null;
  backedUp: boolean;
  label: string | null;
  createdAt: string;
  lastUsedAt: string | null;
}

function rowToCredential(row: any): GuestCredential {
  let transports: string[] | null = null;
  try {
    const parsed = row.transports ? JSON.parse(String(row.transports)) : null;
    if (Array.isArray(parsed)) transports = parsed.filter((t: unknown) => typeof t === "string");
  } catch {
    transports = null;
  }
  return {
    id: Number(row.id),
    guestSlug: row.guestSlug ?? row.guest_slug,
    credentialId: row.credentialId ?? row.credential_id,
    publicKey: row.publicKey ?? row.public_key,
    counter: Number(row.counter ?? 0),
    transports,
    deviceType: row.deviceType ?? row.device_type ?? null,
    backedUp: Boolean(row.backedUp ?? row.backed_up ?? 0),
    label: row.label ?? null,
    createdAt: row.createdAt ?? row.created_at,
    lastUsedAt: row.lastUsedAt ?? row.last_used_at ?? null,
  };
}

export interface CreateGuestCredentialParams {
  guestSlug: string;
  credentialId: string;
  publicKey: string;
  counter?: number;
  transports?: string[] | null;
  deviceType?: string | null;
  backedUp?: boolean;
  label?: string | null;
}

export async function createGuestCredential(params: CreateGuestCredentialParams): Promise<GuestCredential> {
  const db = await getDb();
  await db.insert(guestCredentialsTable).values({
    guestSlug: params.guestSlug,
    credentialId: params.credentialId,
    publicKey: params.publicKey,
    counter: params.counter ?? 0,
    transports: params.transports ? JSON.stringify(params.transports) : null,
    deviceType: params.deviceType ?? null,
    backedUp: params.backedUp ? 1 : 0,
    label: params.label ?? null,
  });
  const created = await getGuestCredentialByCredentialId(params.credentialId);
  if (!created) throw new Error("Failed to create guest credential");
  return created;
}

export async function getGuestCredentialByCredentialId(credentialId: string): Promise<GuestCredential | null> {
  if (!credentialId) return null;
  const db = await getDb();
  const rows = await db.select().from(guestCredentialsTable).where(eq(guestCredentialsTable.credentialId, credentialId)).limit(1);
  return rows.length ? rowToCredential(rows[0]) : null;
}

export async function listGuestCredentials(guestSlug: string): Promise<GuestCredential[]> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(guestCredentialsTable)
    .where(eq(guestCredentialsTable.guestSlug, guestSlug))
    .orderBy(asc(guestCredentialsTable.createdAt));
  return rows.map(rowToCredential);
}

export async function countGuestCredentials(guestSlug: string): Promise<number> {
  const db = await getDb();
  const rows = await db
    .select({ id: guestCredentialsTable.id })
    .from(guestCredentialsTable)
    .where(eq(guestCredentialsTable.guestSlug, guestSlug));
  return rows.length;
}

/** Advance the signature counter after a verified assertion + stamp last use. */
export async function touchGuestCredential(credentialId: string, counter: number): Promise<void> {
  const db = await getDb();
  await db
    .update(guestCredentialsTable)
    .set({ counter, lastUsedAt: nowSql })
    .where(eq(guestCredentialsTable.credentialId, credentialId));
}

/** Revoke one credential (admin: lost authenticator). True when a row went. */
export async function deleteGuestCredential(guestSlug: string, credentialId: string): Promise<boolean> {
  const db = await getDb();
  const rows = await db
    .delete(guestCredentialsTable)
    .where(and(eq(guestCredentialsTable.guestSlug, guestSlug), eq(guestCredentialsTable.credentialId, credentialId)))
    .returning({ id: guestCredentialsTable.id });
  return rows.length > 0;
}

/** Removes ALL device bindings for a guest (admin recovery: allows a fresh first bind). */
export async function unlinkGuestDevices(guestSlug: string): Promise<number> {
  const db = await getDb();
  const existing = await db
    .select({ id: guestDevicesTable.id })
    .from(guestDevicesTable)
    .where(eq(guestDevicesTable.guestSlug, guestSlug));
  // Passkey credentials go with the bindings: unlinking is the recovery path
  // for a lost authenticator, so the fresh first bind must be able to enrol
  // a new passkey too.
  await db.delete(guestCredentialsTable).where(eq(guestCredentialsTable.guestSlug, guestSlug));
  if (existing.length === 0) return 0;
  await db.delete(guestDevicesTable).where(eq(guestDevicesTable.guestSlug, guestSlug));
  // Admin-initiated unlink reopens the first-bind window for the next device.
  await db.update(guestsTable).set({ linkIssuedAt: nowSql, updatedAt: nowSql }).where(eq(guestsTable.slug, guestSlug));
  return existing.length;
}

export async function logGuestAccess(params: {
  guestSlug: string;
  entityId: string;
  success: boolean;
  ip?: string | null;
  /** B01 motive code persisted with the attempt (null = no detail). */
  errorCode?: string | null;
  /** B01 device label snapshot (see getDeviceLabel). */
  deviceLabel?: string | null;
}): Promise<void> {
  await logAccess({
    userId: null,
    entityId: params.entityId,
    success: params.success,
    ip: params.ip ?? null,
    guestSlug: params.guestSlug,
    errorCode: params.errorCode ?? null,
    deviceLabel: params.deviceLabel ?? null,
  });
}

/**
 * B01: stored label for a bound device key, or null when the device is not
 * registered for this guest or was bound without a label. Read-only; the
 * key is hashed the same way as everywhere else (never persisted raw).
 */
export async function getDeviceLabel(guestSlug: string, deviceKey: string): Promise<string | null> {
  if (!deviceKey) return null;
  const db = await getDb();
  const deviceHash = hashDeviceKey(deviceKey);
  const rows = await db
    .select({ label: guestDevicesTable.label })
    .from(guestDevicesTable)
    .where(and(eq(guestDevicesTable.guestSlug, guestSlug), eq(guestDevicesTable.deviceHash, deviceHash)))
    .limit(1);
  if (rows.length === 0) return null;
  const label = (rows[0] as any).label;
  return typeof label === "string" && label.trim() !== "" ? label : null;
}

// ── Schedule / validity ──

function parseDbDatetime(value: string): Date | null {
  const d = new Date(value.includes("T") ? value : value.replace(" ", "T"));
  return Number.isNaN(d.getTime()) ? null : d;
}

function parseTimeToMinutes(value: string | null | undefined): number | null {
  if (!value) return null;
  const m = /^(\d{1,2}):(\d{2})(?::\d{2})?$/.exec(value.trim());
  if (!m) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  if (h > 23 || min > 59) return null;
  return h * 60 + min;
}

/** Non-empty schedule string field ("" from a cleared form input = absent). */
function scheduleStringField(v: string | null | undefined): string | undefined {
  return typeof v === "string" && v.trim() !== "" ? v : undefined;
}

/** True if `minutes` falls in [start, end]; supports overnight ranges (e.g. 22:00–06:00) */
function inTimeWindow(start: number | null, end: number | null, minutes: number): boolean {
  if (start === null || end === null) return true;
  if (start <= end) return minutes >= start && minutes <= end;
  return minutes >= start || minutes <= end;
}

function buildDateTime(date: string | null | undefined, time: string | null | undefined, fallbackTime: string): Date | null {
  if (!date) return null;
  const t = scheduleStringField(time) ?? fallbackTime;
  // Pad a legacy 1-digit hour: strict ISO parsers reject "2026-12-07T9:00".
  const padded = t.replace(/^(\d):/, "0$1:");
  const d = new Date(`${date}T${padded}`);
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
 * - T10 fail-closed: a present schedule that does not validate (unknown
 *   mode, malformed time/date, missing required field, unparseable stored
 *   JSON) denies access. Already-stored malformed schedules are denied
 *   until an admin fixes them; valid schedules evaluate exactly as before.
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

  const rawSchedule: unknown = g.schedule;
  if (rawSchedule === undefined || rawSchedule === null || rawSchedule === "") return true;
  const schedule = parseSchedule(rawSchedule);
  if (!schedule || !validateGuestSchedule(schedule).ok) return false;

  const startMin = parseTimeToMinutes(schedule.startTime);
  const endMin = parseTimeToMinutes(schedule.endTime);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  switch (schedule.mode) {
    case "once": {
      const start = buildDateTime(schedule.startDate, schedule.startTime, "00:00:00");
      const end = buildDateTime(scheduleStringField(schedule.endDate) ?? schedule.startDate, schedule.endTime, "23:59:59");
      if (!start || !end) return false;
      if (now < start) return false;
      if (now > end) return false;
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
      return false;
  }
}

/**
 * A06: derived guest access status — a STABLE CODE for display, computed
 * from the same data and rules as isGuestAccessValid above (no rule
 * changes: derivation never mutates anything, and the expiry cron may keep
 * deactivating rows). Field name in APIs: `accessStatus`.
 *
 * Precedence when several states coincide (highest first):
 *   1. "caducado"        expires_at set and now > expires_at (or unparsable,
 *                        mirroring validity). Wins over "revocado" so a
 *                        guest the cron deactivated for EXPIRY never reads
 *                        as revoked.
 *   2. "revocado"        active = 0 (and not expired).
 *   3. "programado"      once-mode window still in the future (start ahead).
 *   4. "fuera_de_horario" started but outside today's window/day (daily,
 *                        weekdays, custom, or a once window already ended).
 *   5. "vigente"         valid right now (isGuestAccessValid === true).
 * Labels/texts are UX's job; these codes are the contract.
 */
export type GuestAccessStatus = "vigente" | "programado" | "fuera_de_horario" | "caducado" | "revocado";

export function deriveGuestAccessStatus(guest: GuestLike, now: Date = new Date()): GuestAccessStatus {
  const g = guest as any;

  const expiresAt: string | null = g.expiresAt ?? g.expires_at ?? null;
  if (expiresAt) {
    const exp = parseDbDatetime(expiresAt);
    if (!exp || now > exp) return "caducado";
  }

  if (!g.active) return "revocado";

  const rawSchedule: unknown = g.schedule;
  if (rawSchedule === undefined || rawSchedule === null || rawSchedule === "") return "vigente";
  const schedule = parseSchedule(rawSchedule);
  // T10: an invalid stored schedule is never "vigente" (mirrors the
  // fail-closed validity check above, keeping vigente <=> valid).
  if (!schedule || !validateGuestSchedule(schedule).ok) return "fuera_de_horario";

  const startMin = parseTimeToMinutes(schedule.startTime);
  const endMin = parseTimeToMinutes(schedule.endTime);
  const nowMinutes = now.getHours() * 60 + now.getMinutes();

  switch (schedule.mode) {
    case "once": {
      const start = buildDateTime(schedule.startDate, schedule.startTime, "00:00:00");
      if (!start) return "fuera_de_horario";
      if (now < start) return "programado";
      const end = buildDateTime(scheduleStringField(schedule.endDate) ?? schedule.startDate, schedule.endTime, "23:59:59");
      if (!end || now > end) return "fuera_de_horario";
      return "vigente";
    }
    case "daily":
      return inTimeWindow(startMin, endMin, nowMinutes) ? "vigente" : "fuera_de_horario";
    case "weekdays": {
      const jsDay = now.getDay();
      if (jsDay < 1 || jsDay > 5) return "fuera_de_horario";
      return inTimeWindow(startMin, endMin, nowMinutes) ? "vigente" : "fuera_de_horario";
    }
    case "custom": {
      if (!Array.isArray(schedule.days) || schedule.days.length === 0) return "fuera_de_horario";
      const mondayBased = (now.getDay() + 6) % 7;
      if (!schedule.days.includes(mondayBased)) return "fuera_de_horario";
      return inTimeWindow(startMin, endMin, nowMinutes) ? "vigente" : "fuera_de_horario";
    }
    default:
      return "fuera_de_horario";
  }
}
