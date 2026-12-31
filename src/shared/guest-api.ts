import {
  countGuestCredentials,
  countGuestDevices,
  createGuest,
  deleteGuest,
  deleteGuestCredential,
  deriveGuestAccessStatus,
  getEntity,
  getAllEntities,
  getGuestBySlug,
  getGuestEntities,
  getGuestEntityGrant,
  getGuestPasswordHash,
  hashGuestPassword,
  countGuestsFiltered,
  isGuestAccessValid,
  listGuests,
  listGuestsFiltered,
  listGuestsMatching,
  normalizeEntityGrants,
  regenerateGuestSlug,
  resetGuestEntityUses,
  setGuestActive,
  setGuestCustomSlug as dbSetGuestCustomSlug,
  setGuestEntities,
  setGuestEntityLimits,
  unlinkGuestDevices,
  updateGuest,
  recordAdminAudit,
  validateEntityLimits,
  validateEntityResets,
  validateGuestSchedule,
  type AuditActor,
} from "@/db";

export type { AuditActor } from "@/db";

/**
 * Audit actor for the shared cores: console routes pass the admin-session
 * actor, v1/MCP routes the API-token actor (`api_token`, token id + label +
 * scope, never the token). Callers that omit it (legacy tests/scripts) are
 * recorded as an `unknown` admin session so no mutation escapes the log.
 */
export function adminSessionActor(id: string, ip?: string | null): AuditActor {
  return { kind: "admin_session", id, label: id, scope: null, ip: ip ?? null };
}

export function apiTokenActor(auth: { tokenId: number; name: string; scope: string }, ip?: string | null): AuditActor {
  return { kind: "api_token", id: String(auth.tokenId), label: auth.name, scope: auth.scope, ip: ip ?? null };
}

async function auditGuest(actor: AuditActor | undefined, action: string, entityRef: string, details: unknown): Promise<void> {
  try {
    await recordAdminAudit({
      actor: actor ?? { kind: "admin_session", id: "unknown", label: null, scope: null, ip: null },
      action,
      entityKind: "guest",
      entityRef,
      details,
    });
  } catch (e) {
    // Audit must never turn a successful mutation into a failed request.
    console.error(`[audit] failed to record ${action} for ${entityRef}:`, e instanceof Error ? e.message : String(e));
  }
}
import { computeGuestExpiry, type ExpiryPreset } from "@/shared/giltza";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { isValidGeo } from "@/shared/geo";
import { getEffectiveConfig } from "@/shared/setup";
import { validateApprovalNotifyServices } from "@/shared/ha-client";
import { isWebAuthnExternalUrlUsable } from "@/shared/webauthn";
import { parseGuestEmailField } from "@/shared/email-settings";
import { computeAccessChanges, sendAccessEditedEmail, sendAccessInvitationEmail } from "@/shared/email";

/**
 * Shared guest operations behind both API surfaces:
 * - session/ingress-authenticated `/api/giltza/guests*` (admin console)
 * - Bearer-token `/api/v1/guests*` (Home Assistant integration, scripts)
 * Error results carry the same status/error/code the routes always returned.
 */

export type CoreResult<T> =
  | { ok: true; status: number; body: T }
  | { ok: false; status: number; error: string; code: string };

const PRESETS: ExpiryPreset[] = ["24h", "today22", "7d", "permanent", "custom"];

/**
 * Payload view for a guest record (T16):
 * - `full`: the historical internal/console shape — includes `slug` and the
 *   exact geofence coordinates. Used by the session/ingress console and by
 *   write-scope API tokens.
 * - `read`: dedicated read projection for read-scope Bearer tokens. The
 *   guest slug IS a public bearer credential (`/guest/<slug>` opens the
 *   pass), and `geoLat`/`geoLng` are the exact geofence coordinates, so a
 *   read-only integration must not receive either — not even in single
 *   detail responses where the caller supplied the slug. The radius and
 *   `hasGeo` stay (a radius without a centre is not a location).
 */
export type GuestView = "full" | "read";

export function toReadGuestView<T extends Record<string, unknown>>(guest: T): Omit<T, "slug" | "geoLat" | "geoLng"> {
  const { slug: _slug, geoLat: _geoLat, geoLng: _geoLng, ...rest } = guest;
  return rest;
}

export async function guestWithMeta(g: Awaited<ReturnType<typeof getGuestBySlug>>, view: GuestView = "full") {
  if (!g) return null;
  const now = new Date();
  const full = {
    ...g,
    valid: isGuestAccessValid(g, now),
    accessStatus: deriveGuestAccessStatus(g, now),
    // Bound surfaces: legacy device rows + enrolled passkey credentials
    // (the console's bind-state chips read this as "linked or not").
    deviceCount: (await countGuestDevices(g.slug)) + (await countGuestCredentials(g.slug)),
    entities: await getGuestEntities(g.slug),
  };
  return view === "read" ? toReadGuestView(full) : full;
}

export async function listGuestsWithMeta(view: GuestView = "full") {
  const guests = await listGuests();
  return Promise.all(guests.map((g) => guestWithMeta(g, view)));
}

// ── Phase 4A list pagination/filtering (v1 + MCP; console passes params
// through only when supplied, so its default full-list shape is untouched) ──

export interface ListQuery {
  limit: number;
  offset: number;
  q?: string;
  active?: boolean;
  valid?: boolean;
}

export type ListParamsResult =
  | { ok: true; present: boolean; query: ListQuery }
  | { ok: false; error: string; code: string };

const LIST_KEYS = ["limit", "offset", "q", "active", "valid"] as const;

/**
 * Shared limit/offset/q/active/valid parsing for the JSON list endpoints.
 * `present` is true when the caller supplied ANY paging/filter param —
 * routes return the legacy full array untouched when it is false, and the
 * paged array + X-Total-Count when true. Invalid numeric/boolean values
 * are a stable 400 `invalid_body` (not activity's clamp). Devices pass
 * `allowActiveValid=false`: active/valid are ignored there entirely
 * (not filters, not even counted as present).
 */
export function parseListParams(
  params: URLSearchParams,
  opts: { allowActiveValid: boolean },
): ListParamsResult {
  const fail = (error: string): ListParamsResult => ({ ok: false, error, code: "invalid_body" });
  const present = LIST_KEYS.some(
    (k) => (k === "active" || k === "valid" ? opts.allowActiveValid && params.has(k) : params.has(k)),
  );
  let limit = 100;
  if (params.has("limit")) {
    const raw = params.get("limit") ?? "";
    if (!/^\d+$/.test(raw)) return fail("limit must be an integer between 1 and 100");
    limit = Number(raw);
    if (limit < 1 || limit > 100) return fail("limit must be an integer between 1 and 100");
  }
  let offset = 0;
  if (params.has("offset")) {
    const raw = params.get("offset") ?? "";
    if (!/^\d+$/.test(raw) || Number(raw) > 1_000_000) return fail("offset must be a non-negative integer");
    offset = Number(raw);
  }
  const query: ListQuery = { limit, offset };
  const q = params.get("q");
  if (q !== null && q.trim() !== "") query.q = q;
  if (opts.allowActiveValid) {
    for (const key of ["active", "valid"] as const) {
      if (!params.has(key)) continue;
      const raw = (params.get(key) ?? "").toLowerCase();
      if (raw === "true" || raw === "1") query[key] = true;
      else if (raw === "false" || raw === "0") query[key] = false;
      else return fail(`${key} must be true or false`);
    }
  }
  return { ok: true, present, query };
}

/**
 * Filtered+paged guest list in the existing order (created_at asc; filters
 * first, then slice). `q` matches name, plus slug only for the full view
 * (read projection must not leak slug existence through search). `valid`
 * uses the same `isGuestAccessValid` computation as the guest views.
 */
export async function listGuestsPage(query: ListQuery, view: GuestView = "full") {
  const filters = { q: query.q, active: query.active, includeSlug: view === "full" };
  let total: number;
  let page: Awaited<ReturnType<typeof listGuestsFiltered>>;
  if (query.valid !== undefined) {
    const now = new Date();
    const matched = (await listGuestsMatching(filters)).filter(
      (g) => isGuestAccessValid(g, now) === query.valid,
    );
    total = matched.length;
    page = matched.slice(query.offset, query.offset + query.limit);
  } else {
    total = await countGuestsFiltered(filters);
    page = await listGuestsFiltered(filters, query.limit, query.offset);
  }
  const rows = await Promise.all(page.map((g) => guestWithMeta(g, view)));
  return { rows, total, limit: query.limit, offset: query.offset };
}

export async function createGuestFromBody(
  body: any,
  opts?: { requestOrigin?: string | null; actor?: AuditActor },
): Promise<CoreResult<any>> {
  const fail = (error: string, code: string, status = 400): CoreResult<any> => ({ ok: false, status, error, code });

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return fail("name required", "invalid_body");
  }
  const relation = typeof body?.relation === "string" && body.relation.trim()
    ? body.relation.trim()
    : "Visita";
  // Optional recipient for the automatic invitation email; absent/null/empty
  // stays valid (no mail) for API compatibility.
  const emailParsed = parseGuestEmailField(body?.email);
  if (!emailParsed.ok) {
    return fail("email must be a valid email address or empty", "invalid_body");
  }
  const email = emailParsed.email;
  const preset: ExpiryPreset = PRESETS.includes(body?.expiryPreset) ? body.expiryPreset : "permanent";

  let expiry;
  try {
    expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
  } catch (e) {
    return fail((e as Error).message, "invalid_body");
  }

  const schedule = body?.schedule ?? null;
  if (schedule !== null) {
    const checked = validateGuestSchedule(schedule);
    if (!checked.ok) {
      return fail(checked.error, "invalid_schedule");
    }
  }

  const entityIds: number[] = Array.isArray(body?.entityIds) ? body.entityIds : [];
  for (const id of entityIds) {
    if (!Number.isInteger(id)) {
      return fail("entityIds must be integer ids", "invalid_body");
    }
    const entity = await getEntity(id);
    if (!entity) {
      return fail(`Entity ${id} not found`, "not_found");
    }
  }

  const limitsParsed = validateEntityLimits(body?.entityLimits);
  if (!limitsParsed.ok) {
    return fail("entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
  }
  for (const [idRaw, maxUses] of Object.entries(limitsParsed.limits)) {
    const id = Number(idRaw);
    if (!entityIds.includes(id)) {
      return fail(`entityLimits id ${id} is not granted`, "invalid_body");
    }
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      return fail("entityLimits values must be integer >= 1 or null", "invalid_body");
    }
  }

  const resetsParsed = validateEntityResets(body?.entityResets);
  if (!resetsParsed.ok) {
    return fail("entityResets must map entity ids to daily, weekly or null", "invalid_body");
  }
  for (const idRaw of Object.keys(resetsParsed.resets)) {
    const id = Number(idRaw);
    if (!entityIds.includes(id)) {
      return fail(`entityResets id ${id} is not granted`, "invalid_body");
    }
  }

  const requireApproval = body?.requireApproval === true;
  // Approval notify targets: plural list wins when present; the legacy
  // singular string (or a list under the old name) keeps working. Validated
  // strictly in approval mode and cleared entirely when the switch is off.
  let approvalNotifyServices: string[] = [];
  const approvalNotifyInput =
    body?.approvalNotifyServices !== undefined ? body.approvalNotifyServices : body?.approvalNotifyService;
  if (requireApproval && approvalNotifyInput !== undefined && approvalNotifyInput !== null) {
    const checked = validateApprovalNotifyServices(approvalNotifyInput);
    if (!checked.ok) {
      return fail(checked.error, "invalid_body");
    }
    approvalNotifyServices = checked.list;
  }
  const requirePasskey = body?.requirePasskey === true;
  // Per-open verification defaults ON with the master switch; an explicit
  // `requirePasskeyToOpen: false` demotes the passkey to linking-only proof
  // (openings then authorize with the deviceKey bound at link time).
  const requirePasskeyToOpen = requirePasskey && body?.requirePasskeyToOpen !== false;
  // Passkey mode replaces the whole device-binding model (deviceKey AND the
  // multi-device password): force both off so no password is ever asked.
  const allowMultiDevice = body?.allowMultiDevice === true && !requirePasskey;
  if (requirePasskey) {
    // Fail at creation time, not at the front door: a configured public URL
    // that cannot serve WebAuthn (plain http / IP) can never enroll a passkey.
    let externalUrl = "";
    try {
      externalUrl = (await getEffectiveConfig()).externalUrl;
    } catch {
      externalUrl = "";
    }
    if (!isWebAuthnExternalUrlUsable(externalUrl)) {
      return fail(
        "Passkeys require an https public URL with a domain (not an IP or plain http)",
        "passkey_not_configured",
        400,
      );
    }
  }
  let passwordHash: string | null = null;
  if (allowMultiDevice) {
    const password = typeof body?.password === "string" ? body.password : "";
    if (!isStrongGuestPassword(password)) {
      return fail("password must be 8+ chars with upper, lower, number and symbol", "weak_password");
    }
    try {
      passwordHash = hashGuestPassword(password);
    } catch {
      return fail("weak password", "weak_password");
    }
  }

  const hasGeoKeys =
    body?.geoLat !== undefined || body?.geoLng !== undefined || body?.geoRadiusM !== undefined;
  let geoLat: number | null = null;
  let geoLng: number | null = null;
  let geoRadiusM: number | null = null;
  if (hasGeoKeys) {
    const rawLat = body?.geoLat ?? null;
    const rawLng = body?.geoLng ?? null;
    const rawR = body?.geoRadiusM ?? null;
    if (rawLat === null || rawLng === null || rawR === null) {
      return fail("geo requires lat, lng and radius", "invalid_body");
    }
    geoLat = Number(rawLat);
    geoLng = Number(rawLng);
    geoRadiusM = Number(rawR);
    if (!isValidGeo(geoLat, geoLng, geoRadiusM)) {
      return fail("invalid geo (lat -90..90, lng -180..180, radius 10..5000)", "invalid_body");
    }
  }

  // Optional personalised slug (/guest/<custom>): validated + uniqueness
  // checked here; the generated slug remains the default.
  let customSlug: string | undefined;
  const rawCustom = body?.customSlug ?? body?.slug;
  if (rawCustom !== undefined && rawCustom !== null && String(rawCustom).trim() !== "") {
    const checked = validateCustomSlug(rawCustom);
    if (!checked.ok) {
      return fail(checked.error, checked.code);
    }
    if (await getGuestBySlug(checked.slug)) {
      return fail("That link is already taken", "slug_taken", 409);
    }
    customSlug = checked.slug;
  }

  const guest = await createGuest({
    ...(customSlug ? { slug: customSlug } : {}),
    name,
    email,
    relation,
    expiresAt: expiry.expiresAt,
    expiresLabel: expiry.expiresLabel,
    expiryPreset: preset,
    schedule,
    allowMultiDevice,
    requirePasskey,
    requirePasskeyToOpen,
    requireApproval,
    approvalNotifyServices,
    approvalNotifyService: approvalNotifyServices[0] ?? null,
    passwordHash,
    geoLat,
    geoLng,
    geoRadiusM,
  });
  await setGuestEntities(guest.slug, normalizeEntityGrants(entityIds, limitsParsed.limits, resetsParsed.resets));
  await auditGuest(opts?.actor, "guest.create", guest.slug, {
    name: guest.name,
    relation: guest.relation,
    expiryPreset: guest.expiryPreset,
    expiresAt: guest.expiresAt,
    entityIds,
    hasGeo: guest.hasGeo,
    ...(guest.hasGeo ? { geoRadiusM: guest.geoRadiusM } : {}),
    allowMultiDevice: Boolean(guest.allowMultiDevice),
    hasPassword: guest.hasPassword,
    hasEmail: Boolean(guest.email),
    requirePasskey: guest.requirePasskey,
    requirePasskeyToOpen: guest.requirePasskeyToOpen,
    requireApproval: guest.requireApproval,
    approvalNotifyServices: guest.approvalNotifyServices,
    scheduleMode: guest.schedule?.mode ?? null,
  });
  const createdEntities = await getGuestEntities(guest.slug);
  // Automatic invitation email: exactly once on this success path (the
  // mailer dedupes by slug); failures never roll back the creation.
  // `emailLocale` (sender's active UI locale) is evaluated at send time and
  // never persisted; absent/unsupported falls back to Spanish in the mailer.
  await sendAccessInvitationEmail(guest, createdEntities, {
    requestOrigin: opts?.requestOrigin ?? null,
    emailLocale: typeof body?.emailLocale === "string" ? body.emailLocale : null,
  });
  return {
    ok: true,
    status: 201,
    body: {
      ...guest,
      valid: isGuestAccessValid(guest),
      entities: createdEntities,
    },
  };
}

type GuestSnap = Awaited<ReturnType<typeof getGuestBySlug>>;

/**
 * Redacted before/after diff for `guest.update` audit entries: only fields
 * that actually changed. Secrets never appear (password is recorded as a
 * `hasPassword` boolean flip only); geo is recorded as an off/on mode (plus
 * radius and a coarse `centerChanged` flag) — exact coordinates are never
 * written to the audit log.
 */
function guestUpdateDiff(
  before: NonNullable<GuestSnap>,
  after: NonNullable<GuestSnap>,
  beforeEntityIds: number[],
  afterEntityIds: number[],
): Record<string, unknown> {
  const diff: Record<string, unknown> = {};
  const scalar = (key: string, b: unknown, a: unknown) => {
    if (b !== a) diff[key] = { before: b, after: a };
  };
  scalar("name", before.name, after.name);
  scalar("relation", before.relation, after.relation);
  scalar("expiresAt", before.expiresAt, after.expiresAt);
  scalar("expiresLabel", before.expiresLabel, after.expiresLabel);
  scalar("expiryPreset", before.expiryPreset, after.expiryPreset);
  scalar("active", Boolean(before.active), Boolean(after.active));
  scalar("allowMultiDevice", Boolean(before.allowMultiDevice), Boolean(after.allowMultiDevice));
  scalar("requirePasskey", before.requirePasskey, after.requirePasskey);
  scalar("requirePasskeyToOpen", before.requirePasskeyToOpen, after.requirePasskeyToOpen);
  scalar("requireApproval", before.requireApproval, after.requireApproval);
  if (JSON.stringify(before.approvalNotifyServices) !== JSON.stringify(after.approvalNotifyServices)) {
    diff.approvalNotifyServices = { before: before.approvalNotifyServices, after: after.approvalNotifyServices };
  }
  if (JSON.stringify(before.schedule) !== JSON.stringify(after.schedule)) {
    diff.schedule = { beforeMode: before.schedule?.mode ?? null, afterMode: after.schedule?.mode ?? null };
  }
  scalar("hasPassword", before.hasPassword, after.hasPassword);
  scalar("hasEmail", Boolean(before.email), Boolean(after.email));
  const geoChanged =
    before.hasGeo !== after.hasGeo ||
    before.geoRadiusM !== after.geoRadiusM ||
    (before.hasGeo && after.hasGeo && (before.geoLat !== after.geoLat || before.geoLng !== after.geoLng));
  if (geoChanged) {
    diff.geo = {
      before: before.hasGeo ? "on" : "off",
      after: after.hasGeo ? "on" : "off",
      ...(before.geoRadiusM !== after.geoRadiusM ? { geoRadiusM: { before: before.geoRadiusM, after: after.geoRadiusM } } : {}),
      ...(before.hasGeo && after.hasGeo && (before.geoLat !== after.geoLat || before.geoLng !== after.geoLng)
        ? { centerChanged: true }
        : {}),
    };
  }
  const idsKey = (ids: number[]) => [...ids].sort((x, y) => x - y).join(",");
  if (idsKey(beforeEntityIds) !== idsKey(afterEntityIds)) {
    diff.entityIds = { before: beforeEntityIds, after: afterEntityIds };
  }
  return diff;
}

/**
 * Shared guest update behind console PUT `/api/giltza/guests/{slug}`, v1
 * PUT `/api/v1/guests/{slug}` (write scope) and MCP `update_guest`. The
 * body logic was extracted verbatim from the console PUT route: same
 * validation order, error codes/statuses/messages and partial-update
 * semantics; the slug itself is NOT editable here (regenerate/custom-link
 * remain the only paths) — a `slug` field in the body is ignored exactly
 * as the console route always did.
 *
 * Known discrepancy preserved deliberately (pinned by guests-put tests;
 * re-examined in Phase 4E and kept): unlike create, PUT only persists
 * `schedule` when the effective preset is `custom` (otherwise it stores
 * null, and moving the preset away from custom clears it). UI evidence:
 * AccessConsole sends `schedule` only with the custom preset on BOTH
 * create and edit (`schedule: expires.value === "custom" ? … : null`), so
 * PUT-custom-only is the console contract; create persisting a schedule
 * sent directly via API with a non-custom preset remains the only
 * divergence, and no in-repo client exercises it.
 */
export async function updateGuestFromBody(
  slug: string,
  body: any,
  actor?: AuditActor,
  opts?: { requestOrigin?: string | null },
): Promise<CoreResult<any>> {
  const fail = (error: string, code: string, status = 400): CoreResult<any> => ({ ok: false, status, error, code });

  const existing = await getGuestBySlug(slug);
  if (!existing) {
    return fail("Guest not found", "guest_not_found", 404);
  }
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return fail("Invalid JSON body", "invalid_body");
  }
  const beforeEntities = await getGuestEntities(slug);
  const beforeEntityIds = beforeEntities.map((e) => e.id);

  const hasName = body?.name !== undefined;
  const hasEmail = body?.email !== undefined;
  const hasRelation = body?.relation !== undefined;
  const hasPreset = body?.expiryPreset !== undefined;
  const hasSchedule = body?.schedule !== undefined;
  const hasEntityIds = body?.entityIds !== undefined;
  const hasEntityLimits = body?.entityLimits !== undefined;
  const hasEntityResets = body?.entityResets !== undefined;
  const hasActive = body?.active !== undefined;
  const hasMulti = body?.allowMultiDevice !== undefined;
  const hasPasskey = body?.requirePasskey !== undefined;
  const hasPasskeyToOpen = body?.requirePasskeyToOpen !== undefined;
  const hasApproval = body?.requireApproval !== undefined;
  const hasApprovalNotify = body?.approvalNotifyService !== undefined || body?.approvalNotifyServices !== undefined;
  const hasPassword = body?.password !== undefined;
  const hasGeo = body?.geoLat !== undefined || body?.geoLng !== undefined || body?.geoRadiusM !== undefined;
  if (!hasName && !hasEmail && !hasRelation && !hasPreset && !hasSchedule && !hasEntityIds && !hasEntityLimits && !hasEntityResets && !hasActive && !hasMulti && !hasPasskey && !hasPasskeyToOpen && !hasPassword && !hasGeo && !hasApproval && !hasApprovalNotify) {
    return fail("Nothing to update", "invalid_body");
  }

  const patch: Record<string, unknown> = {};

  if (hasName) {
    const name = typeof body.name === "string" ? body.name.trim() : "";
    if (!name) {
      return fail("name must be a non-empty string", "invalid_body");
    }
    (patch as any).name = name;
  }

  if (hasEmail) {
    const emailParsed = parseGuestEmailField(body.email);
    if (!emailParsed.ok) {
      return fail("email must be a valid email address or empty", "invalid_body");
    }
    (patch as any).email = emailParsed.email;
  }

  if (hasRelation) {
    if (typeof body.relation !== "string" || !body.relation.trim()) {
      return fail("relation must be a non-empty string", "invalid_body");
    }
    (patch as any).relation = body.relation.trim();
  }

  // Expiry preset recalculation (same rules as POST).
  let preset: ExpiryPreset | null = null;
  if (hasPreset) {
    if (!PRESETS.includes(body.expiryPreset)) {
      return fail("Invalid expiryPreset", "invalid_body");
    }
    preset = body.expiryPreset as ExpiryPreset;
    let expiry;
    try {
      expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
    } catch (e) {
      return fail((e as Error).message, "invalid_body");
    }
    (patch as any).expiryPreset = preset;
    (patch as any).expiresAt = expiry.expiresAt;
    (patch as any).expiresLabel = expiry.expiresLabel;
  }

  // Schedule: only has effect with the 'custom' preset; otherwise store null.
  if (hasSchedule) {
    const effectivePreset = preset ?? existing.expiryPreset;
    if (body.schedule !== null) {
      const checked = validateGuestSchedule(body.schedule);
      if (!checked.ok) {
        return fail(checked.error, "invalid_schedule");
      }
    }
    (patch as any).schedule = effectivePreset === "custom" ? (body.schedule ?? null) : null;
  } else if (hasPreset && preset !== "custom") {
    // Preset changed away from custom without an explicit schedule → clear it.
    (patch as any).schedule = null;
  }

  let entityLimits: Record<number, number | null> = {};
  if (hasEntityIds) {
    if (!Array.isArray(body.entityIds)) {
      return fail("entityIds must be an array of integer ids", "invalid_body");
    }
    for (const id of body.entityIds) {
      if (!Number.isInteger(id)) {
        return fail("entityIds must be integer ids", "invalid_body");
      }
      const entity = await getEntity(id);
      if (!entity) {
        return fail(`Entity ${id} not found`, "not_found");
      }
    }
  }
  if (hasEntityLimits) {
    const parsed = validateEntityLimits(body.entityLimits);
    if (!parsed.ok) {
      return fail("entityLimits must map entity ids to integer >= 1 or null", "invalid_body");
    }
    entityLimits = parsed.limits;
    for (const [idRaw, maxUses] of Object.entries(entityLimits)) {
      const id = Number(idRaw);
      if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
        return fail("entityLimits values must be integer >= 1 or null", "invalid_body");
      }
      if (hasEntityIds) {
        if (!(body.entityIds as number[]).includes(id)) {
          return fail(`entityLimits id ${id} is not granted`, "invalid_body");
        }
      } else {
        const grants = await getGuestEntities(slug);
        if (!grants.some((g) => g.id === id)) {
          return fail(`entityLimits id ${id} is not granted`, "invalid_body");
        }
      }
      const entity = await getEntity(id);
      if (!entity) {
        return fail(`Entity ${id} not found`, "not_found");
      }
    }
  }

  let entityResets: Record<number, "daily" | "weekly" | null> = {};
  if (hasEntityResets) {
    const parsed = validateEntityResets(body.entityResets);
    if (!parsed.ok) {
      return fail("entityResets must map entity ids to daily, weekly or null", "invalid_body");
    }
    entityResets = parsed.resets;
    for (const idRaw of Object.keys(entityResets)) {
      const id = Number(idRaw);
      if (hasEntityIds) {
        if (!(body.entityIds as number[]).includes(id)) {
          return fail(`entityResets id ${id} is not granted`, "invalid_body");
        }
      } else {
        const grants = await getGuestEntities(slug);
        if (!grants.some((g) => g.id === id)) {
          return fail(`entityResets id ${id} is not granted`, "invalid_body");
        }
      }
    }
  }

  if (hasActive) {
    if (typeof body.active !== "boolean") {
      return fail("active (boolean) required", "invalid_body");
    }
    (patch as any).active = body.active;
  }

  // Item 69: extending the duration of an access that expired by time must
  // reactivate it. The expiry cron deactivates with active=0 — the same flag
  // a manual revoke sets — but deriveGuestAccessStatus already classifies
  // that pre-edit state as "caducado" (not "revocado") when expiresAt is
  // past. So when this edit moves expiresAt back into the future (or clears
  // it) and the caller sent no explicit `active`, reactivate. A manually
  // revoked, unexpired access derives "revocado" here and stays off; an
  // explicit active:false above still wins. (An access both manually revoked
  // and past expiresAt is indistinguishable from cron-expired in the stored
  // model — there is no revoked-by/reason column — and already reads
  // "caducado", so it follows the expired path.)
  if (!hasActive && hasPreset && deriveGuestAccessStatus(existing, new Date()) === "caducado") {
    const now = new Date();
    const nextExpiresAt = (patch as any).expiresAt as string | null;
    const nextExpiry =
      nextExpiresAt === null ? null : new Date(nextExpiresAt.includes("T") ? nextExpiresAt : nextExpiresAt.replace(" ", "T"));
    if (nextExpiresAt === null || (nextExpiry && !Number.isNaN(nextExpiry.getTime()) && nextExpiry.getTime() > now.getTime())) {
      (patch as any).active = true;
    }
  }

  // Passkey mode replaces device binding AND the multi-device password:
  // whenever the resulting access requires a passkey, multi-password is
  // forced off (hash cleared) regardless of what the body asks for.
  const effectivePasskey =
    typeof body?.requirePasskey === "boolean" ? body.requirePasskey : Boolean(existing.requirePasskey);
  // Per-open verification: explicit field wins; turning the master switch on
  // from off defaults it to ON; otherwise keep the stored effective value.
  const effectivePasskeyToOpen = !effectivePasskey
    ? false
    : hasPasskeyToOpen
      ? body.requirePasskeyToOpen === true
      : hasPasskey && body.requirePasskey === true && !existing.requirePasskey
        ? true
        : Boolean(existing.requirePasskeyToOpen);

  // Multi-device + password: activar exige password fuerte salvo que ya tenga hash.
  // Desactivar limpia el hash y mantiene los devices vinculados.
  if (hasMulti) {
    if (typeof body.allowMultiDevice !== "boolean") {
      return fail("allowMultiDevice must be boolean", "invalid_body");
    }
    if (effectivePasskey) {
      (patch as any).allowMultiDevice = false;
      (patch as any).passwordHash = null;
    } else {
      (patch as any).allowMultiDevice = body.allowMultiDevice;
      if (body.allowMultiDevice === false) {
        (patch as any).passwordHash = null;
      }
    }
  }
  if (hasPasskey) {
    if (typeof body.requirePasskey !== "boolean") {
      return fail("requirePasskey must be boolean", "invalid_body");
    }
    if (body.requirePasskey) {
      let externalUrl = "";
      try {
        externalUrl = (await getEffectiveConfig()).externalUrl;
      } catch {
        externalUrl = "";
      }
      if (!isWebAuthnExternalUrlUsable(externalUrl)) {
        return fail(
          "Passkeys require an https public URL with a domain (not an IP or plain http)",
          "passkey_not_configured",
        );
      }
    }
    (patch as any).requirePasskey = body.requirePasskey;
    if (body.requirePasskey) {
      (patch as any).allowMultiDevice = false;
      (patch as any).passwordHash = null;
    }
  }
  if (hasPasskeyToOpen && typeof body.requirePasskeyToOpen !== "boolean") {
    return fail("requirePasskeyToOpen must be boolean", "invalid_body");
  }
  if (hasPasskey || hasPasskeyToOpen) {
    (patch as any).requirePasskeyToOpen = effectivePasskeyToOpen;
  }
  // Approval mode: turning it off clears the stored notify choices; every
  // chosen target must look like domain/service (max 10, deduped). The
  // plural list wins when present; the legacy singular string (or a list
  // under the old name) keeps working. When only the targets are sent, the
  // stored flag decides (targets cleared when flag is off).
  const effectiveApproval =
    typeof body?.requireApproval === "boolean" ? body.requireApproval : Boolean(existing.requireApproval);
  if (hasApproval) {
    if (typeof body.requireApproval !== "boolean") {
      return fail("requireApproval must be boolean", "invalid_body");
    }
    (patch as any).requireApproval = body.requireApproval;
    if (!body.requireApproval) {
      (patch as any).approvalNotifyService = null;
      (patch as any).approvalNotifyServices = [];
    }
  }
  if (hasApprovalNotify) {
    const input = body.approvalNotifyServices !== undefined ? body.approvalNotifyServices : body.approvalNotifyService;
    if (input === null || (typeof input === "string" && input.trim() === "") || (Array.isArray(input) && input.length === 0)) {
      (patch as any).approvalNotifyService = null;
      (patch as any).approvalNotifyServices = [];
    } else {
      const checked = validateApprovalNotifyServices(input);
      if (!checked.ok) {
        return fail(checked.error, "invalid_body");
      }
      (patch as any).approvalNotifyServices = effectiveApproval ? checked.list : [];
      (patch as any).approvalNotifyService = effectiveApproval ? (checked.list[0] ?? null) : null;
    }
  }
  if (hasPassword && !effectivePasskey) {
    const pw = typeof body.password === "string" ? body.password : "";
    if (pw === "") {
      // Vacío = conservar hash actual (edición sin cambio de contraseña).
      // Si se está activando multi sin hash previo, es error (se valida abajo).
    } else {
      if (!isStrongGuestPassword(pw)) {
        return fail("password must be 8+ chars with upper, lower, number and symbol", "weak_password");
      }
      try {
        (patch as any).passwordHash = hashGuestPassword(pw);
      } catch {
        return fail("weak password", "weak_password");
      }
    }
  }
  // Si el resultado final es multi=true, debe quedar un hash (existente o nuevo).
  {
    const effectiveMulti =
      (patch as any).allowMultiDevice !== undefined
        ? Boolean((patch as any).allowMultiDevice)
        : Boolean(existing.allowMultiDevice);
    if (effectiveMulti && !effectivePasskey) {
      const newHash = (patch as any).passwordHash as string | null | undefined;
      if (newHash === null) {
        return fail("password required when multi-device is enabled", "weak_password");
      }
      if (newHash === undefined) {
        const currentHash = await getGuestPasswordHash(slug);
        if (!currentHash) {
          return fail("password required when multi-device is enabled", "weak_password");
        }
      }
    }
  }

  // Geofencing: null en las 3 = desactivar; si alguna es número, las 3 deben ser válidas
  // (mezclando con los valores existentes cuando el body trae solo parte).
  if (hasGeo) {
    const effLat = body.geoLat !== undefined ? body.geoLat : (existing as any).geoLat;
    const effLng = body.geoLng !== undefined ? body.geoLng : (existing as any).geoLng;
    const effR = body.geoRadiusM !== undefined ? body.geoRadiusM : (existing as any).geoRadiusM;
    const allNull = effLat === null && effLng === null && effR === null;
    const anyNull = effLat === null || effLng === null || effR === null;
    if (anyNull && !allNull) {
      return fail("geo requires lat, lng and radius", "invalid_body");
    }
    if (allNull) {
      (patch as any).geoLat = null;
      (patch as any).geoLng = null;
      (patch as any).geoRadiusM = null;
    } else {
      const lat = Number(effLat);
      const lng = Number(effLng);
      const r = Number(effR);
      if (!isValidGeo(lat, lng, r)) {
        return fail("invalid geo (lat -90..90, lng -180..180, radius 10..5000)", "invalid_body");
      }
      (patch as any).geoLat = lat;
      (patch as any).geoLng = lng;
      (patch as any).geoRadiusM = r;
    }
  }

  await updateGuest(slug, patch as any);
  if (hasEntityIds) {
    // Full grant replacement: preserves `uses` for kept entities, resets to 0
    // for newly added ones; removed entities lose their counter.
    await setGuestEntities(slug, normalizeEntityGrants(body.entityIds as number[], entityLimits, entityResets));
  } else if (hasEntityLimits || hasEntityResets) {
    await setGuestEntityLimits(slug, entityLimits, entityResets);
  }

  const updated = await getGuestBySlug(slug);
  const entities = await getGuestEntities(slug);
  await auditGuest(
    actor,
    "guest.update",
    slug,
    guestUpdateDiff(existing, updated!, beforeEntityIds, entities.map((e) => e.id)),
  );
  // Automatic edited-invitation email (only when the access has an email);
  // failures never roll back the edit.
  await sendAccessEditedEmail(
    updated!,
    entities,
    computeAccessChanges(
      existing,
      beforeEntities,
      updated!,
      entities,
      typeof body?.emailLocale === "string" ? body.emailLocale : null,
    ),
    {
      requestOrigin: opts?.requestOrigin ?? null,
      emailLocale: typeof body?.emailLocale === "string" ? body.emailLocale : null,
    },
  );
  return {
    ok: true,
    status: 200,
    body: {
      ...updated,
      valid: isGuestAccessValid(updated!),
      entities,
    },
  };
}

export async function patchGuestActive(slug: string, body: any, actor?: AuditActor): Promise<CoreResult<any>> {
  if (typeof body?.active !== "boolean") {
    return { ok: false, status: 400, error: "active (boolean) required", code: "invalid_body" };
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  await setGuestActive(slug, body.active);
  await auditGuest(actor, "guest.set_active", slug, { active: { before: Boolean(guest.active), after: body.active } });
  // Enriched shape (same as PUT/create): `valid` + granted entities. The
  // console UI still reloads its table after PATCH, so extra fields are
  // purely additive for v1/MCP callers.
  const updated = (await getGuestBySlug(slug)) ?? { ...guest, active: body.active ? 1 : 0 };
  return {
    ok: true,
    status: 200,
    body: { ...updated, valid: isGuestAccessValid(updated as any), entities: await getGuestEntities(slug) },
  };
}

export async function regenerateGuest(slug: string, actor?: AuditActor): Promise<CoreResult<any>> {
  const rotated = await regenerateGuestSlug(slug);
  if (!rotated) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  await auditGuest(actor, "guest.regenerate_link", rotated.slug, { previousSlug: slug, newSlug: rotated.slug });
  return { ok: true, status: 200, body: { ...rotated, valid: isGuestAccessValid(rotated), entities: await getGuestEntities(rotated.slug) } };
}

/** How long a fresh link stays bindable by its first device. */
export const BIND_WINDOW_MS = 5 * 60_000;

function parseDbDateTime(value: string | null | undefined): Date | null {
  if (!value) return null;
  // DB timestamps from nowSql are UTC walls (datetime('now')/TO_CHAR(NOW())):
  // parse them as UTC, not local, or the deadline shifts by the TZ offset.
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

/** When the current link stops accepting its first device binding. Legacy
 *  rows without linkIssuedAt fall back to createdAt (already expired). */
export function linkBindDeadline(guest: { linkIssuedAt?: string | null; createdAt?: string }): Date | null {
  const issued = parseDbDateTime(guest.linkIssuedAt) ?? parseDbDateTime(guest.createdAt);
  return issued ? new Date(issued.getTime() + BIND_WINDOW_MS) : null;
}

export function isLinkBindExpired(
  guest: { linkIssuedAt?: string | null; createdAt?: string },
  now: Date = new Date(),
): boolean {
  const deadline = linkBindDeadline(guest);
  return deadline !== null && now.getTime() > deadline.getTime();
}

/** True when the link never bound a device (or enrolled a passkey) and its
 *  window has passed. Already-bound/enrolled guests are unaffected. */
export async function isFirstBindExpired(
  guest: Awaited<ReturnType<typeof getGuestBySlug>>,
): Promise<boolean> {
  if (!guest || !isLinkBindExpired(guest)) return false;
  return (await countGuestDevices(guest.slug)) === 0 && (await countGuestCredentials(guest.slug)) === 0;
}

const RESERVED_SLUGS = new Set([
  "api", "login", "docs", "mcp", "guest", "admin", "new", "edit", "setup",
  "settings", "ajustes", "accesos", "dispositivos", "actividad", "datos", "inicio",
]);

export const CUSTOM_SLUG_MIN_LENGTH = 16;
export const CUSTOM_SLUG_MAX_LENGTH = 50;

/**
 * T4: a custom slug IS the public credential, so it must not be short or
 * guessable like a bare name (the generated slug carries 128 bits; a custom
 * one has no random suffix). Policy for NEW custom slugs only — already
 * issued slugs (custom or generated) keep working untouched: 16-50 chars of
 * lowercase letters/digits/hyphens, starting and ending alphanumeric, with
 * at least one letter and at least one digit. The error spells the policy
 * out so the console/MCP/API UIs can surface it verbatim as the warning.
 */
export function validateCustomSlug(
  raw: unknown,
): { ok: true; slug: string } | { ok: false; error: string; code: string } {
  const slug = typeof raw === "string" ? raw.trim().toLowerCase() : "";
  if (!/^[a-z0-9](?:[a-z0-9-]{0,48}[a-z0-9])?$/.test(slug) || slug.length > CUSTOM_SLUG_MAX_LENGTH) {
    return { ok: false, error: "Invalid slug (16-50 chars: lowercase letters, digits and hyphens, starting and ending with a letter or digit)", code: "invalid_slug" };
  }
  if (RESERVED_SLUGS.has(slug)) {
    return { ok: false, error: "That slug is reserved", code: "invalid_slug" };
  }
  if (slug.length < CUSTOM_SLUG_MIN_LENGTH) {
    return {
      ok: false,
      error:
        "Custom slug too short: use 16-50 characters with letters and digits (a short or predictable link can be guessed), or leave it empty for the generated link",
      code: "invalid_slug",
    };
  }
  if (!/[a-z]/.test(slug) || !/[0-9]/.test(slug)) {
    return {
      ok: false,
      error:
        "Custom slug must mix letters and digits (16-50 chars): a guessable link can be opened by anyone who finds it, or leave it empty for the generated link",
      code: "invalid_slug",
    };
  }
  return { ok: true, slug };
}

export async function setCustomGuestSlug(slug: string, rawCustom: unknown, actor?: AuditActor): Promise<CoreResult<any>> {
  const checked = validateCustomSlug(rawCustom);
  if (!checked.ok) {
    return { ok: false, status: 400, error: checked.error, code: checked.code };
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  if (checked.slug === slug) {
    return { ok: false, status: 400, error: "That is already the current link", code: "invalid_slug" };
  }
  const updated = await dbSetGuestCustomSlug(slug, checked.slug);
  if (updated === null) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  if (updated === "taken") {
    return { ok: false, status: 409, error: "That link is already taken", code: "slug_taken" };
  }
  await auditGuest(actor, "guest.set_custom_link", updated.slug, { previousSlug: slug, newSlug: updated.slug });
  return { ok: true, status: 200, body: { ...updated, valid: isGuestAccessValid(updated), entities: await getGuestEntities(updated.slug) } };
}

// ── Phase 2 lifecycle cores (shared by console, v1 and MCP) ──

export interface ConfirmOpts {
  actor?: AuditActor;
  /** Explicit confirm flag from the caller (required on v1/MCP surfaces). */
  confirm?: boolean;
  /** When true, `confirm: true` is mandatory (v1/MCP destructive ops). */
  requireConfirm?: boolean;
}

function confirmGate(opts?: ConfirmOpts): CoreResult<any> | null {
  if (opts?.requireConfirm && opts.confirm !== true) {
    return { ok: false, status: 400, error: "confirm: true is required for this operation", code: "confirm_required" };
  }
  return null;
}

/**
 * Delete a guest pass and everything bound to it (grants, devices,
 * credentials, open requests, idempotency records — see `deleteGuest`).
 * Audited BEFORE the cascade with a redacted summary (name/active/geo mode
 * only). The console DELETE passes no confirm requirement (unchanged
 * behaviour); v1/MCP require `confirm: true`.
 */
export async function deleteGuestCore(slug: string, opts?: ConfirmOpts): Promise<CoreResult<any>> {
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  const denied = confirmGate(opts);
  if (denied) return denied;
  await auditGuest(opts?.actor, "guest.delete", slug, {
    name: guest.name,
    active: Boolean(guest.active),
    hasGeo: guest.hasGeo,
    ...(guest.hasGeo ? { geoRadiusM: guest.geoRadiusM } : {}),
  });
  await deleteGuest(slug);
  return { ok: true, status: 200, body: { success: true } };
}

/**
 * Binding recovery: unlink ALL bound devices (and passkey credentials, as
 * the DB core does) so the link can bind again — mirrors console
 * DELETE /guests/[slug]/devices exactly (the console has no refusal rules
 * here; unlinking is the recovery path in every mode).
 */
export async function unlinkGuestDevicesCore(slug: string, opts?: ConfirmOpts): Promise<CoreResult<any>> {
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  const denied = confirmGate(opts);
  if (denied) return denied;
  const credentialsBefore = await countGuestCredentials(slug);
  const removed = await unlinkGuestDevices(slug);
  await auditGuest(opts?.actor, "guest.unlink_devices", slug, {
    removedDevices: removed,
    removedCredentials: credentialsBefore,
  });
  return { ok: true, status: 200, body: { success: true, removed } };
}

/** Revoke exactly ONE passkey credential (lost authenticator), leaving the rest intact. */
export async function revokeGuestPasskeyCore(
  slug: string,
  credentialId: unknown,
  opts?: ConfirmOpts,
): Promise<CoreResult<any>> {
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  const denied = confirmGate(opts);
  if (denied) return denied;
  const id = typeof credentialId === "string" ? credentialId.trim() : "";
  if (!id) {
    return { ok: false, status: 400, error: "credentialId required", code: "invalid_body" };
  }
  const removed = await deleteGuestCredential(slug, id);
  if (!removed) {
    return { ok: false, status: 404, error: "Credential not found", code: "credential_not_found" };
  }
  await auditGuest(opts?.actor, "guest.revoke_passkey", slug, { credentialId: id });
  return { ok: true, status: 200, body: { success: true, removed: 1 } };
}

/**
 * Reset one grant use counter to 0 with `usesResetAt` = today, following the
 * DB reset-window semantics (the counter then counts against the fresh
 * window). `entityParam` is the numeric door id (as in `entityIds` grants)
 * or the HA `entity_id` string; both resolve to the same grant.
 */
export async function resetGuestUsesCore(
  slug: string,
  entityParam: number | string,
  actor?: AuditActor,
): Promise<CoreResult<any>> {
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  let entityDbId: number | null = null;
  let haEntityId: string | null = null;
  if (typeof entityParam === "number" && Number.isInteger(entityParam)) {
    entityDbId = entityParam;
    const entity = await getEntity(entityDbId);
    haEntityId = entity?.entity_id ?? null;
  } else if (typeof entityParam === "string" && /^\d+$/.test(entityParam.trim())) {
    entityDbId = Number(entityParam.trim());
    const entity = await getEntity(entityDbId);
    haEntityId = entity?.entity_id ?? null;
  } else if (typeof entityParam === "string" && entityParam.trim()) {
    const entities = await getAllEntities();
    const found = entities.find((e) => e.entity_id === entityParam.trim());
    if (!found) {
      return { ok: false, status: 404, error: "Entity not found", code: "not_found" };
    }
    entityDbId = found.id;
    haEntityId = found.entity_id;
  } else {
    return { ok: false, status: 400, error: "entityId required", code: "invalid_body" };
  }

  const grant = await getGuestEntityGrant(slug, entityDbId);
  if (!grant) {
    return { ok: false, status: 404, error: "Entity not granted to this guest", code: "entity_not_granted" };
  }
  const previousUses = await resetGuestEntityUses(slug, entityDbId);
  await auditGuest(actor, "guest.reset_uses", slug, {
    entityId: entityDbId,
    ...(haEntityId ? { entity_id: haEntityId } : {}),
    previousUses: previousUses ?? grant.uses,
    newUses: 0,
  });
  const fresh = await getGuestEntityGrant(slug, entityDbId);
  return {
    ok: true,
    status: 200,
    body: {
      success: true,
      guestSlug: slug,
      entityId: entityDbId,
      entity_id: haEntityId,
      previousUses: previousUses ?? grant.uses,
      uses: 0,
      maxUses: fresh?.maxUses ?? grant.maxUses,
      remaining: (fresh?.maxUses ?? grant.maxUses) === null ? null : (fresh?.maxUses ?? grant.maxUses),
      resetPolicy: fresh?.resetPolicy ?? grant.resetPolicy,
      usesResetAt: fresh?.usesResetAt ?? null,
    },
  };
}
