import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  getGuestEntities,
  isDeviceRegistered,
  countGuestDevices,
  isGuestAccessValid,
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
    })),
    expiresAt: guest.expiresAt,
    expiresLabel: guest.expiresLabel,
    expiryPreset: guest.expiryPreset ?? null,
    schedule: guest.schedule,
    valid: isGuestAccessValid(guest, new Date()),
    active: Boolean(guest.active),
    // First bind wins: linkable only while NO device is bound yet.
    linkable: boundDevices === 0,
    deviceRegistered: deviceKey
      ? await isDeviceRegistered(slug, deviceKey)
      : false,
  });
};
