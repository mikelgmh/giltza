import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  getGuestEntities,
  isDeviceRegistered,
  countGuestDevices,
  isGuestAccessValid,
  getGuestPasswordHash,
} from "@/db";
import { resolveHaConfig, fetchHaStates, json } from "@/shared/giltza";

/**
 * PUBLIC endpoint (no admin auth): the guest link itself is the credential.
 * Returns everything the guest page needs — and nothing sensitive
 * (no device keys or hashes, no HA tokens).
 *
 * Optional `?deviceKey=` reports whether the calling browser is registered
 * without ever exposing the stored hashes.
 */
export const GET: APIRoute = async ({ params, request }) => {
  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  const url = new URL(request.url);
  const deviceKey =
    url.searchParams.get("deviceKey") ?? url.searchParams.get("device_key") ?? "";

  const grants = await getGuestEntities(slug);
  const boundDevices = await countGuestDevices(slug);
  const allowMulti = Boolean((guest as any).allowMultiDevice);
  const passwordHash = await getGuestPasswordHash(slug);
  const needsPassword = boundDevices > 0 && allowMulti && Boolean(passwordHash);
  const hasGeo = Boolean((guest as any).hasGeo);
  const geoRadiusM =
    typeof (guest as any).geoRadiusM === "number" ? (guest as any).geoRadiusM : null;

  // Live lock state (graceful: 'unknown' when HA is unreachable)
  const { url: haUrl, token } = await resolveHaConfig();
  const states = await fetchHaStates(haUrl, token);
  const stateMap = new Map((states ?? []).map((s) => [s.entity_id, s.state]));

  return json({
    guestName: guest.name,
    entities: grants.map((g) => ({
      name: g.name,
      entity_id: g.entityId,
      state: stateMap.get(g.entityId) ?? "unknown",
      maxUses: g.maxUses,
      uses: g.uses,
      remaining: g.remaining,
    })),
    expiresAt: guest.expiresAt,
    expiresLabel: guest.expiresLabel,
    expiryPreset: guest.expiryPreset ?? null,
    schedule: guest.schedule,
    valid: isGuestAccessValid(guest, new Date()),
    active: Boolean(guest.active),
    // First bind wins salvo multi-device con contraseña: linkable si no hay
    // bindings o si el acceso permite multi (el POST verificará la password).
    allowMultiDevice: allowMulti,
    hasPassword: Boolean(passwordHash),
    needsPassword,
    linkable: boundDevices === 0 || allowMulti,
    // Geofencing: el invitado solo sabe si hay restricción + radio aproximado,
    // nunca el punto exacto (vive solo en el servidor / consola admin).
    hasGeo,
    geoRestricted: hasGeo,
    geoRadiusM,
    deviceRegistered: deviceKey
      ? await isDeviceRegistered(slug, deviceKey)
      : false,
  });
};
