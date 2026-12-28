import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  getGuestEntities,
  isDeviceRegistered,
  countGuestDevices,
  isGuestAccessValid,
  deriveGuestAccessStatus,
  getGuestPasswordHash,
} from "@/db";
import { resolveHaConfig, fetchHaStates, ensureTrustedProxies, getClientIp, json, formatDbDatetime } from "@/shared/giltza";
import { isFirstBindExpired, linkBindDeadline } from "@/shared/guest-api";
import { createRateLimiter, registerRateLimiter } from "@/shared/rate-limit";

/**
 * PUBLIC endpoint (no admin auth): the guest link itself is the credential.
 * Returns everything the guest page needs — and nothing sensitive
 * (no device keys or hashes, no HA tokens).
 *
 * The device key is sent by the guest page in the `X-Device-Key` header
 * (never in the URL, so it stays out of access logs and browser history).
 * A `?deviceKey=` query parameter is still accepted for backwards
 * compatibility with older cached clients, but the header wins.
 *
 * Unbound browsers get live states masked as `unknown`: the guest page only
 * renders entity states after linking, so there is no reason to disclose
 * live lock state (or confirm anything beyond slug validity) beforehand.
 */

// Slug-enumeration oracle protection: same pattern as open.ts / devices.ts.
const accessLimiter = registerRateLimiter("guest-access", createRateLimiter(30, 60_000));

export const GET: APIRoute = async ({ params, request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);
  const limited = accessLimiter.check(`guest-access:${ip}`);
  if (!limited.allowed) {
    return json(
      { error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter },
      429,
    );
  }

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
    request.headers.get("x-device-key") ??
    url.searchParams.get("deviceKey") ??
    url.searchParams.get("device_key") ??
    "";

  const grants = await getGuestEntities(slug);
  const boundDevices = await countGuestDevices(slug);
  const allowMulti = Boolean((guest as any).allowMultiDevice);
  const passwordHash = await getGuestPasswordHash(slug);
  const needsPassword = boundDevices > 0 && allowMulti && Boolean(passwordHash);
  const hasGeo = Boolean((guest as any).hasGeo);
  const geoRadiusM =
    typeof (guest as any).geoRadiusM === "number" ? (guest as any).geoRadiusM : null;

  const deviceRegistered = deviceKey ? await isDeviceRegistered(slug, deviceKey) : false;
  const bindExpired = boundDevices === 0 && (await isFirstBindExpired(guest));
  const bindDeadline = linkBindDeadline(guest);

  // Live lock state (graceful: 'unknown' when HA is unreachable). Masked for
  // unbound browsers (see above) — states are only rendered post-link.
  const { url: haUrl, token } = await resolveHaConfig();
  const states = deviceRegistered ? await fetchHaStates(haUrl, token) : null;
  const stateMap = new Map((states ?? []).map((s) => [s.entity_id, s.state]));

  return json({
    guestName: guest.name,
    entities: grants.map((g) => ({
      name: g.name,
      entity_id: g.entityId,
      // G07: public contract now exposes the linked device's HA domain/service
      // (additive/optional fields — older clients ignore them). The guest view
      // uses them instead of deriving the domain from `entity_id`.
      domain: g.domain,
      service: g.service,
      state: stateMap.get(g.entityId) ?? "unknown",
      maxUses: g.maxUses,
      uses: g.uses,
      remaining: g.remaining,
      resetPolicy: g.resetPolicy,
    })),
    expiresAt: guest.expiresAt,
    expiresLabel: guest.expiresLabel,
    expiryPreset: guest.expiryPreset ?? null,
    schedule: guest.schedule,
    valid: isGuestAccessValid(guest, new Date()),
    // A06: stable derived status code (vigente/programado/fuera_de_horario/
    // caducado/revocado) — additive; labels are UX's layer.
    accessStatus: deriveGuestAccessStatus(guest, new Date()),
    active: Boolean(guest.active),
    // First bind wins salvo multi-device con contraseña: linkable si no hay
    // bindings o si el acceso permite multi (el POST verificará la password).
    allowMultiDevice: allowMulti,
    hasPassword: Boolean(passwordHash),
    needsPassword,
    linkable: boundDevices === 0 ? !bindExpired : allowMulti,
    bindExpired,
    bindDeadlineAt: bindDeadline ? formatDbDatetime(bindDeadline) : null,
    // Geofencing: el invitado solo sabe si hay restricción + radio aproximado,
    // nunca el punto exacto (vive solo en el servidor / consola admin).
    hasGeo,
    geoRestricted: hasGeo,
    geoRadiusM,
    deviceRegistered,
  });
};
