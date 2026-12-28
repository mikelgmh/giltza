import {
  createGuest,
  deriveGuestAccessStatus,
  getEntity,
  getGuestBySlug,
  getGuestEntities,
  hashGuestPassword,
  isGuestAccessValid,
  listGuests,
  normalizeEntityGrants,
  regenerateGuestSlug,
  setGuestActive,
  setGuestEntities,
  validateEntityLimits,
  validateEntityResets,
} from "@/db";
import { computeGuestExpiry, type ExpiryPreset } from "@/shared/giltza";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { isValidGeo } from "@/shared/geo";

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

export async function guestWithMeta(g: Awaited<ReturnType<typeof getGuestBySlug>>) {
  if (!g) return null;
  const now = new Date();
  return {
    ...g,
    valid: isGuestAccessValid(g, now),
    accessStatus: deriveGuestAccessStatus(g, now),
    entities: await getGuestEntities(g.slug),
  };
}

export async function listGuestsWithMeta() {
  const guests = await listGuests();
  return Promise.all(guests.map((g) => guestWithMeta(g)));
}

export async function createGuestFromBody(body: any): Promise<CoreResult<any>> {
  const fail = (error: string, code: string, status = 400): CoreResult<any> => ({ ok: false, status, error, code });

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return fail("name required", "invalid_body");
  }
  const relation = typeof body?.relation === "string" && body.relation.trim()
    ? body.relation.trim()
    : "Visita";
  const preset: ExpiryPreset = PRESETS.includes(body?.expiryPreset) ? body.expiryPreset : "permanent";

  let expiry;
  try {
    expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
  } catch (e) {
    return fail((e as Error).message, "invalid_body");
  }

  const schedule = body?.schedule ?? null;
  if (schedule !== null && (typeof schedule !== "object" || typeof schedule.mode !== "string")) {
    return fail("Invalid schedule", "invalid_body");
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

  const allowMultiDevice = body?.allowMultiDevice === true;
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

  const guest = await createGuest({
    name,
    relation,
    expiresAt: expiry.expiresAt,
    expiresLabel: expiry.expiresLabel,
    expiryPreset: preset,
    schedule,
    allowMultiDevice,
    passwordHash,
    geoLat,
    geoLng,
    geoRadiusM,
  });
  await setGuestEntities(guest.slug, normalizeEntityGrants(entityIds, limitsParsed.limits, resetsParsed.resets));
  return { ok: true, status: 201, body: { ...guest, valid: isGuestAccessValid(guest), entities: await getGuestEntities(guest.slug) } };
}

export async function patchGuestActive(slug: string, body: any): Promise<CoreResult<any>> {
  if (typeof body?.active !== "boolean") {
    return { ok: false, status: 400, error: "active (boolean) required", code: "invalid_body" };
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  await setGuestActive(slug, body.active);
  return { ok: true, status: 200, body: await getGuestBySlug(slug) };
}

export async function regenerateGuest(slug: string): Promise<CoreResult<any>> {
  const rotated = await regenerateGuestSlug(slug);
  if (!rotated) {
    return { ok: false, status: 404, error: "Guest not found", code: "guest_not_found" };
  }
  return { ok: true, status: 200, body: { ...rotated, valid: isGuestAccessValid(rotated), entities: await getGuestEntities(rotated.slug) } };
}
