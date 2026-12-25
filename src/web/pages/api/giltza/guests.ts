import type { APIRoute } from "astro";
import {
  listGuests,
  createGuest,
  getGuestEntities,
  setGuestEntities,
  getEntity,
  isGuestAccessValid,
  deriveGuestAccessStatus,
  hashGuestPassword,
  normalizeEntityGrants,
  validateEntityLimits,
  validateEntityResets,
} from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import {
  computeGuestExpiry,
  json,
  type ExpiryPreset,
} from "@/shared/giltza";
import { isStrongGuestPassword } from "@/shared/guest-password";
import { isValidGeo } from "@/shared/geo";

const PRESETS: ExpiryPreset[] = ["24h", "today22", "7d", "permanent", "custom"];

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const now = new Date();
  const guests = await listGuests();
  const result = await Promise.all(
    guests.map(async (g) => ({
      ...g,
      valid: isGuestAccessValid(g, now),
      // A06: same derived status as the public access response.
      accessStatus: deriveGuestAccessStatus(g, now),
      entities: await getGuestEntities(g.slug),
    })),
  );
  return json(result);
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name) {
    return json({ error: "name required", code: "invalid_body" }, 400);
  }
  const relation = typeof body?.relation === "string" && body.relation.trim()
    ? body.relation.trim()
    : "Visita";
  const preset: ExpiryPreset = PRESETS.includes(body?.expiryPreset) ? body.expiryPreset : "permanent";

  let expiry;
  try {
    expiry = computeGuestExpiry(preset, { expiresAt: body?.expiresAt });
  } catch (e) {
    return json({ error: (e as Error).message, code: "invalid_body" }, 400);
  }

  const schedule = body?.schedule ?? null;
  if (schedule !== null && (typeof schedule !== "object" || typeof schedule.mode !== "string")) {
    return json({ error: "Invalid schedule", code: "invalid_body" }, 400);
  }

  const entityIds: number[] = Array.isArray(body?.entityIds) ? body.entityIds : [];
  for (const id of entityIds) {
    if (!Number.isInteger(id)) {
      return json({ error: "entityIds must be integer ids", code: "invalid_body" }, 400);
    }
    const entity = await getEntity(id);
    if (!entity) {
      return json({ error: `Entity ${id} not found`, code: "not_found" }, 400);
    }
  }

  // Optional per-entity use limits: { entityLimits: { "<id>": maxUses | null } }
  // (null / missing key = unlimited). See normalizeEntityGrants docs.
  const limitsParsed = validateEntityLimits(body?.entityLimits);
  if (!limitsParsed.ok) {
    return json({ error: "entityLimits must map entity ids to integer >= 1 or null", code: "invalid_body" }, 400);
  }
  for (const [idRaw, maxUses] of Object.entries(limitsParsed.limits)) {
    const id = Number(idRaw);
    if (!entityIds.includes(id)) {
      return json({ error: `entityLimits id ${id} is not granted`, code: "invalid_body" }, 400);
    }
    if (maxUses !== null && (!Number.isInteger(maxUses) || maxUses < 1)) {
      return json({ error: "entityLimits values must be integer >= 1 or null", code: "invalid_body" }, 400);
    }
  }

  // Optional per-entity reset windows: { "<id>": "daily" | "weekly" | null }.
  const resetsParsed = validateEntityResets(body?.entityResets);
  if (!resetsParsed.ok) {
    return json({ error: "entityResets must map entity ids to daily, weekly or null", code: "invalid_body" }, 400);
  }
  for (const idRaw of Object.keys(resetsParsed.resets)) {
    const id = Number(idRaw);
    if (!entityIds.includes(id)) {
      return json({ error: `entityResets id ${id} is not granted`, code: "invalid_body" }, 400);
    }
  }

  const allowMultiDevice = body?.allowMultiDevice === true;
  let passwordHash: string | null = null;
  if (allowMultiDevice) {
    const password = typeof body?.password === "string" ? body.password : "";
    if (!isStrongGuestPassword(password)) {
      return json({ error: "password must be 8+ chars with upper, lower, number and symbol", code: "weak_password" }, 400);
    }
    try {
      passwordHash = hashGuestPassword(password);
    } catch {
      return json({ error: "weak password", code: "weak_password" }, 400);
    }
  }

  // Geofencing opcional: si viene alguna geo-* deben venir las 3 y ser válidas.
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
      return json({ error: "geo requires lat, lng and radius", code: "invalid_body" }, 400);
    }
    geoLat = Number(rawLat);
    geoLng = Number(rawLng);
    geoRadiusM = Number(rawR);
    if (!isValidGeo(geoLat, geoLng, geoRadiusM)) {
      return json({ error: "invalid geo (lat -90..90, lng -180..180, radius 10..5000)", code: "invalid_body" }, 400);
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

  return json({ ...guest, valid: isGuestAccessValid(guest), entities: await getGuestEntities(guest.slug) }, 201);
};
