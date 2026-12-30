import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  getGuestEntities,
  isDeviceRegistered,
  getDeviceLabel,
  isGuestAccessValid,
  logGuestAccess,
  getGuestCredentialByCredentialId,
  touchGuestCredential,
  createOpenRequest,
  getPendingOpenRequest,
  listPendingOpenRequests,
  listRecentDecidedOpenRequests,
  listDecidedOpenRequests,
  countDecidedOpenRequests,
  type OpenRequestDecidedStatus,
  getAllEntities,
  generatePollToken,
  hashPollToken,
  generateApprovalToken,
  hashApprovalToken,
  createApprovalToken,
} from "@/db";
import { verifyAuthentication, WebAuthnError } from "@/shared/webauthn";
import {
  validateOpenBody,
  openRateLimiter,
  ensureTrustedProxies,
  getClientIp,
  json,
} from "@/shared/giltza";
import { notifyOpenResult, notifyApprovalRequest, resolveDefaultNotifyTargetKey, NOTIFY_FAILURE_CODES } from "@/shared/admin-notify";
import { resolveRequestNotifyLang } from "@/shared/notify-i18n";
import { getEffectiveConfig } from "@/shared/setup";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { toOpenRequestAdminView } from "@/shared/open-request-service";
import {
  PayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonBodyLimited,
} from "@/shared/body-limit";

/**
 * Approval-mode guest surface:
 * - POST: create a pending open request (public, guest credential = slug +
 *   device/passkey exactly like /open, same validations and rate limiter,
 *   but NEVER actuates HA). One pending request per guest+entity: a repeat
 *   tap returns the existing request (202, `deduped: true`, no new token —
 *   polling tokens exist only as hashes once issued).
 * - GET (admin session): pending requests for the console fallback list.
 */
export const POST: APIRoute = async ({ request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);

  const limited = openRateLimiter.check(ip);
  if (!limited.allowed) {
    return json(
      { error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter },
      429,
    );
  }

  let body: unknown;
  try {
    body = await readJsonBodyLimited(request);
  } catch (e) {
    if (e instanceof PayloadTooLargeError) return payloadTooLargeResponse();
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const parsed = validateOpenBody(body);
  if (!parsed.ok) {
    return json({ error: parsed.error, code: "invalid_body" }, 400);
  }
  const { slug, deviceKey, entity_id, lat, lng, accuracy, webauthn } = parsed.value;

  let deviceLabel: string | null = null;
  try {
    deviceLabel = await getDeviceLabel(slug, deviceKey);
  } catch {}

  // Same notification signals as the approval notification below: this
  // browser's `lang` cookie / Accept-Language + the entities record's
  // display name (builder falls back to entity_id).
  const notifyLang = resolveRequestNotifyLang(request.headers);

  const fail = async (status: number, error: string, code: string) => {
    try {
      await logGuestAccess({ guestSlug: slug, entityId: entity_id, success: false, ip, errorCode: code, deviceLabel });
    } catch {}
    let entityName: string | null = null;
    if (NOTIFY_FAILURE_CODES.has(code)) {
      try {
        entityName = (await getAllEntities()).find((e) => e.entity_id === entity_id)?.name ?? null;
      } catch {}
    }
    await notifyOpenResult({ slug, entityId: entity_id, entityName, lang: notifyLang, success: false, code, deviceLabel });
    return json({ error, code }, status);
  };

  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return fail(404, "Guest not found", "guest_not_found");
  }
  if (!guest.requireApproval) {
    return json(
      { error: "This access does not require administrator approval", code: "approval_not_required" },
      400,
    );
  }
  if (!guest.active) {
    return fail(403, "Access not valid", "guest_inactive");
  }
  if (!isGuestAccessValid(guest, new Date())) {
    const raw = guest.expiresAt ?? null;
    const exp = raw ? new Date(raw.includes("T") ? raw : raw.replace(" ", "T")) : null;
    if (exp && !Number.isNaN(exp.getTime()) && new Date() > exp) {
      return fail(403, "Access not valid", "guest_expired");
    }
    return fail(403, "Access not valid", "outside_schedule");
  }

  const grants = await getGuestEntities(slug);
  const grant = grants.find((g) => g.entityId === entity_id);
  if (!grant) {
    return fail(403, "Entity not granted to this guest", "entity_not_granted");
  }
  if (grant.remaining !== null && grant.remaining <= 0) {
    return fail(403, "Entity usage limit reached", "entity_exhausted");
  }

  const verifyPasskeyAtOpen = guest.requirePasskey && guest.requirePasskeyToOpen;
  if (!verifyPasskeyAtOpen && !(await isDeviceRegistered(slug, deviceKey))) {
    return fail(403, "Device not registered", "device_not_registered");
  }

  // Geofencing at REQUEST time (same codes as /open).
  if (guest.hasGeo) {
    const cLat = Number(guest.geoLat);
    const cLng = Number(guest.geoLng);
    const radius = Number(guest.geoRadiusM);
    if (lat === undefined || lat === null || lng === undefined || lng === null) {
      return fail(403, "Location required", "outside_area");
    }
    const { isWithinGeo, isAccuracySufficient } = await import("@/shared/geo");
    if (!isAccuracySufficient(radius, accuracy ?? null)) {
      return fail(403, "Location accuracy too low", "gps_inaccurate");
    }
    const ok = isWithinGeo({ lat: cLat, lng: cLng }, { lat, lng }, radius);
    if (!ok) {
      return fail(403, "Outside allowed area", "outside_area");
    }
  }

  // Dedupe BEFORE the passkey gate: a repeat tap returns the live pending
  // request instead of duplicating it (and without consuming a fresh
  // single-use passkey assertion for nothing).
  const existing = await getPendingOpenRequest(slug, entity_id);
  if (existing) {
    return json(
      {
        id: existing.id,
        status: "pending",
        expiresAt: existing.expiresAt,
        deduped: true,
      },
      202,
    );
  }

  // Passkey gate (per-open tier): a valid assertion proves REQUEST-time
  // authorization; approval later executes without re-verifying it.
  if (verifyPasskeyAtOpen) {
    if (!webauthn) {
      return fail(403, "Passkey required", "passkey_required");
    }
    const credentialId = typeof webauthn.id === "string" ? webauthn.id : "";
    const credential = credentialId ? await getGuestCredentialByCredentialId(credentialId) : null;
    if (!credential || credential.guestSlug !== slug) {
      return fail(403, "Passkey invalid", "passkey_invalid");
    }
    try {
      const { newCounter } = await verifyAuthentication({
        slug,
        entityId: entity_id,
        response: webauthn,
        credential,
      });
      await touchGuestCredential(credential.credentialId, newCounter);
    } catch (e) {
      return fail(403, "Passkey invalid", e instanceof WebAuthnError ? e.code : "passkey_invalid");
    }
  }

  const pollingToken = generatePollToken();
  // Approval tokens are PER NOTIFICATION DEVICE: one distinct random
  // token per selected target (or the single resolved global fallback
  // target). Only SHA-256 hashes are stored, bound to (request, target)
  // in open_request_approval_tokens; each plaintext goes exclusively
  // into that device's notification URI actions (never to the guest,
  // never in this response). Expiry is derived from the request row
  // (created + 5 min) — no independent TTL.
  const notifyTargets =
    guest.approvalNotifyServices && guest.approvalNotifyServices.length > 0
      ? [...guest.approvalNotifyServices]
      : [await resolveDefaultNotifyTargetKey().catch(() => "notify/persistent_notification")];
  const approvalTokensByService: Record<string, string> = {};
  for (const target of notifyTargets) approvalTokensByService[target] = generateApprovalToken();
  // Context capture for the admin solicitudes screen: the client IP comes
  // from the server-side request (trusted-proxy aware, see getClientIp
  // above) and the browser is parsed later from this raw User-Agent. GPS
  // coordinates are stored ONLY when the access has geofencing enabled —
  // with geofencing off they are not collected at all, whatever the client
  // sent.
  const created = await createOpenRequest({
    guestSlug: slug,
    entityId: entity_id,
    pollTokenHash: hashPollToken(pollingToken),
    deviceLabel,
    ip,
    userAgent: request.headers.get("user-agent"),
    geoLat: guest.hasGeo ? lat ?? null : null,
    geoLng: guest.hasGeo ? lng ?? null : null,
    geoAccuracy: guest.hasGeo ? accuracy ?? null : null,
    notifyService: guest.approvalNotifyService,
    notifyServices: notifyTargets,
  });
  for (const [service, token] of Object.entries(approvalTokensByService)) {
    await createApprovalToken(created.id, service, hashApprovalToken(token)).catch(() => {});
  }

  // Best-effort admin notification (URI buttons on mobile_app targets);
  // a notification failure never breaks request creation.
  let consoleUrl: string | null = null;
  try {
    const external = (await getEffectiveConfig()).externalUrl;
    consoleUrl = external && external.trim() !== "" ? external.trim() : new URL(request.url).origin;
  } catch {
    try {
      consoleUrl = new URL(request.url).origin;
    } catch {}
  }
  // Notification door name + language, from the same signals the rest
  // of the product uses: the entities record's display `name` (the
  // console name; builder falls back to entity_id) and this requesting
  // browser's `lang` cookie / Accept-Language (the language the guest
  // page rendered in; no lang is stored on guests/requests/config).
  let entityName: string | null = null;
  try {
    entityName = (await getAllEntities()).find((e) => e.entity_id === entity_id)?.name ?? null;
  } catch {}
  await notifyApprovalRequest({
    requestId: created.id,
    slug,
    guestName: guest.name,
    entityId: entity_id,
    entityName,
    lang: resolveRequestNotifyLang(request.headers),
    deviceLabel,
    serviceOverride: guest.approvalNotifyService,
    serviceOverrides: guest.approvalNotifyServices,
    consoleUrl,
    approvalTokensByService,
    approvalBaseUrl: consoleUrl,
  }).catch(() => false);

  return json(
    {
      id: created.id,
      status: "pending",
      pollingToken,
      expiresAt: created.expiresAt,
    },
    202,
  );
};

/**
 * Resolved-history pagination bounds (same caps convention as /activity:
 * default 10, max 100, offset up to 1e6). Only consulted when the caller
 * sends any of `limit`/`offset`/`status`; a bare request keeps the legacy
 * shape below byte-for-byte.
 */
export const OPEN_REQUESTS_HISTORY_DEFAULT_LIMIT = 10;
export const OPEN_REQUESTS_HISTORY_MAX_LIMIT = 100;
const DECIDED_STATUSES = new Set<string>(["approved", "denied", "expired"]);

function parseHistoryCount(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const url = new URL(request.url);
  const paginated = ["limit", "offset", "status"].some((k) => url.searchParams.has(k));
  const entities = await getAllEntities().catch(() => []);
  const entityNameById = new Map(entities.map((e) => [e.entity_id, e.name] as const));
  const toAdmin = async (r: Awaited<ReturnType<typeof listPendingOpenRequests>>[number]) => {
    const guest = await getGuestBySlug(r.guestSlug).catch(() => null);
    return toOpenRequestAdminView(r, {
      guestName: guest?.name ?? null,
      entityName: entityNameById.get(r.entityId) ?? null,
      // Location context only when geofencing is enabled on the access;
      // the view nulls the coordinates otherwise (req: no map/location
      // without geofencing, even for legacy rows that stored some).
      hasGeo: Boolean(guest?.hasGeo),
      geoLat: guest?.geoLat ?? null,
      geoLng: guest?.geoLng ?? null,
    });
  };

  if (!paginated) {
    // Legacy contract (pending cards + any existing caller): pending list
    // plus the fixed recent decided set (last 20), no totals, no header.
    const pending = await listPendingOpenRequests();
    const history = await listRecentDecidedOpenRequests(20).catch(() => []);
    const requests = await Promise.all(pending.map(toAdmin));
    const historyViews = await Promise.all(history.map(toAdmin));
    return json({ requests, history: historyViews });
  }

  // Paginated resolved set for the console table. `status` accepts only
  // decided statuses (pending is served by `requests` above, never here);
  // the filtered total rides the X-Total-Count header (the /activity
  // convention) and is mirrored in the body as `historyTotal`.
  const statusRaw = url.searchParams.get("status");
  let status: OpenRequestDecidedStatus | null = null;
  if (statusRaw !== null && statusRaw !== "") {
    if (!DECIDED_STATUSES.has(statusRaw)) {
      return json({ error: "Invalid status filter", code: "invalid_body" }, 400);
    }
    status = statusRaw as OpenRequestDecidedStatus;
  }
  const limit = parseHistoryCount(url.searchParams.get("limit"), OPEN_REQUESTS_HISTORY_DEFAULT_LIMIT, 1, OPEN_REQUESTS_HISTORY_MAX_LIMIT);
  const offset = parseHistoryCount(url.searchParams.get("offset"), 0, 0, 1_000_000);

  // listPendingOpenRequests expires stale pendings first, so just-expired
  // rows are already decided when the page/total below are read.
  const pending = await listPendingOpenRequests();
  const [history, total] = await Promise.all([
    listDecidedOpenRequests({ status, limit, offset }),
    countDecidedOpenRequests({ status }),
  ]);
  const requests = await Promise.all(pending.map(toAdmin));
  const historyViews = await Promise.all(history.map(toAdmin));
  const res = json({ requests, history: historyViews, historyTotal: total, historyLimit: limit, historyOffset: offset });
  res.headers.set("X-Total-Count", String(total));
  return res;
};
