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
  getAllEntities,
  hashDeviceKey,
  normalizeIdempotencyKey,
  openPayloadFingerprint,
  getOpenIdempotencyRecord,
  putOpenIdempotencyRecord,
  type OpenIdempotencyRecord,
} from "@/db";
import { verifyAuthentication, WebAuthnError } from "@/shared/webauthn";
import {
  validateOpenBody,
  openRateLimiter,
  ensureTrustedProxies,
  getClientIp,
  json,
} from "@/shared/giltza";
import { actuateGuestOpen } from "@/shared/open-execution";
import { notifyOpenResult, NOTIFY_FAILURE_CODES } from "@/shared/admin-notify";
import { resolveRequestNotifyLang } from "@/shared/notify-i18n";
import {
  PayloadTooLargeError,
  payloadTooLargeResponse,
  readJsonBodyLimited,
} from "@/shared/body-limit";

// ── B11: per guest+entity serialization (single-process scope) ─────────────
// The add-on runs ONE Bun process, so an in-process async mutex keyed by
// `${slug}:${entity_id}` fully serializes check -> actuate -> verify ->
// consume for the same guest+entity: a concurrent twin waits, then re-reads
// the grant and fails entity_exhausted BEFORE actuating (limit 1 => exactly
// one HA service call). Different guests/entities stay parallel. Across
// PROCESSES this mutex does not apply: the pre-existing margin remains (the
// atomic conditional consume still caps the counted uses; only the overlap
// of actuations can exceed it, as documented in consumeGuestEntityUse).
const openLockTails = new Map<string, Promise<void>>();

async function withGuestEntityLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = openLockTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => mine);
  openLockTails.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (openLockTails.get(key) === tail) openLockTails.delete(key);
  }
}

// PUBLIC endpoint (no admin auth): the guest link itself is the credential,
// bound to a registered device key.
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
    // T6: bounded read (Content-Length fast path + streaming byte count),
    // so even a chunked oversize body is rejected before JSON parsing.
    // The /api/* middleware gate applies the same cap to every endpoint.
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

  // T18: optional Idempotency-Key (one per guest tap attempt; the guest UI
  // generates a fresh UUID per attempt and reuses it only for the automatic
  // retry of that same attempt). Absent/empty = legacy behaviour, no
  // storage. Present but over-long = malformed request (400 invalid_body,
  // same convention as the body validation above).
  const rawIdempotencyKey = request.headers.get("idempotency-key");
  let idempotencyKey: string | null = null;
  if (rawIdempotencyKey !== null && rawIdempotencyKey.trim() !== "") {
    idempotencyKey = normalizeIdempotencyKey(rawIdempotencyKey);
    if (!idempotencyKey) {
      return json({ error: "Idempotency-Key too long", code: "invalid_body" }, 400);
    }
  }
  const idempotencyFingerprint = idempotencyKey
    ? openPayloadFingerprint({
        slug,
        entityId: entity_id,
        deviceKeyHash: deviceKey ? hashDeviceKey(deviceKey) : "",
        lat: lat ?? null,
        lng: lng ?? null,
        accuracy: accuracy ?? null,
        webauthnId:
          webauthn && typeof webauthn.id === "string" ? webauthn.id : null,
      })
    : null;

  // B01: device label snapshot for the audit row (best effort — the audit
  // motive code below is what distinguishes the failure; the label is null
  // for unregistered/unlabelled devices and must never block the flow).
  let deviceLabel: string | null = null;
  try {
    deviceLabel = await getDeviceLabel(slug, deviceKey);
  } catch {}

  // Notification language + door name, from the same signals as the
  // approval path: this browser's `lang` cookie / Accept-Language, and
  // the entities record's display `name` (builder falls back to entity_id).
  const notifyLang = resolveRequestNotifyLang(request.headers);

  const fail = async (status: number, error: string, code: string) => {
    try {
      await logGuestAccess({ guestSlug: slug, entityId: entity_id, success: false, ip, errorCode: code, deviceLabel });
    } catch {}
    // B08: admin notification for relevant motive codes only (helper
    // filters); never throws and never changes this response. The door
    // name lookup only runs for codes that will actually notify.
    let entityName: string | null = null;
    if (NOTIFY_FAILURE_CODES.has(code)) {
      try {
        entityName = (await getAllEntities()).find((e) => e.entity_id === entity_id)?.name ?? null;
      } catch {}
    }
    await notifyOpenResult({ slug, entityId: entity_id, entityName, lang: notifyLang, success: false, code, deviceLabel });
    return json({ error, code }, status);
  };

  // The locked section (B11): everything below (re-checks, actuation, B05
  // verification, atomic consume, audit, notify) runs serialized per
  // guest+entity in-process. Extracted as executeOpen so the T18
  // idempotency wrapper can capture its response around the lock.
  const executeOpen = async (): Promise<Response> => {
    const guest = await getGuestBySlug(slug);
    if (!guest) {
      return fail(404, "Guest not found", "guest_not_found");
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

    // Approval mode: a direct open must NEVER actuate — the guest has to
    // create a pending request instead (POST /api/giltza/open-requests),
    // which an admin approves or denies. Enforced server-side so an old
    // cached client (or a hand-made call) cannot bypass the approval.
    if ((guest as any).requireApproval) {
      return fail(409, "This access requires administrator approval", "approval_required");
    }

    const grants = await getGuestEntities(slug);
    const grant = grants.find((g) => g.entityId === entity_id);
    if (!grant) {
      return fail(403, "Entity not granted to this guest", "entity_not_granted");
    }
    // Per-entity use limit: never trigger HA when exhausted (check BEFORE acting).
    // `remaining` already accounts for the reset window (daily/weekly rollover).
    if (grant.remaining !== null && grant.remaining <= 0) {
      return fail(403, "Entity usage limit reached", "entity_exhausted");
    }

    // Two passkey tiers: with per-open verification the WebAuthn assertion
    // (verified below, after geofencing) replaces the deviceKey entirely.
    // With linking-only passkey the deviceKey bound at link time (its
    // registration was passkey-authorized) authorizes openings, like legacy.
    const verifyPasskeyAtOpen = guest.requirePasskey && guest.requirePasskeyToOpen;
    if (!verifyPasskeyAtOpen && !(await isDeviceRegistered(slug, deviceKey))) {
      return fail(403, "Device not registered", "device_not_registered");
    }

    // Geofencing: si el acceso tiene geo, exigir coords y verificar con geolib.
    {
      const g = guest as any;
      if (g.hasGeo) {
        const cLat = Number(g.geoLat);
        const cLng = Number(g.geoLng);
        const radius = Number(g.geoRadiusM);
        if (lat === undefined || lat === null || lng === undefined || lng === null) {
          return fail(403, "Location required", "outside_area");
        }
        const { isWithinGeo, isAccuracySufficient } = await import("@/shared/geo");
        if (!isAccuracySufficient(radius, accuracy ?? null)) {
          // A09: precision too poor to decide distance — its OWN code, kept
          // distinct from outside_area in response + persisted error_code.
          // Criterion (unchanged geo policy): isAccuracySufficient rejects
          // only a numeric accuracy claim above max(1000m, 5*radius); an
          // absent/garbage accuracy claim stays "sufficient" as before.
          // Nothing here reveals the guest's point: neither response nor log
          // carries coordinates (the log stores this code only). Missing
          // coords entirely remain outside_area ("Location required") above.
          return fail(403, "Location accuracy too low", "gps_inaccurate");
        }
        const ok = isWithinGeo({ lat: cLat, lng: cLng }, { lat, lng }, radius);
        if (!ok) {
          return fail(403, "Outside allowed area", "outside_area");
        }
      }
    }

    // Passkey gate (per-open tier): a fresh, single-use assertion signed by
    // a credential enrolled for this access, with user verification.
    // Verified here — after every grant/schedule/geo re-check, before HA.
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

    // Actuation + verification + audit + notify + atomic consume live in
    // the shared execution path (also used for approved requests) so both
    // entry points behave exactly once and identically from here on.
    const acted = await actuateGuestOpen({ slug, entityId: entity_id, ip, deviceLabel, lang: notifyLang });
    return json(acted.body, acted.status);
  };

  // T18: idempotency wrapper INSIDE the per guest+entity lock, so concurrent
  // duplicates (double-tap, automatic retry racing the first attempt)
  // collapse onto ONE execution: the twin waits, then replays the stored
  // result. Lookup happens before every guest/grant check — a replay makes
  // no new authorization decision and no new actuation; it returns the
  // result the first attempt already earned. Same key + different payload
  // fingerprint = 409 idempotency_conflict (existing {error, code}
  // convention). ALL locked-section outcomes are stored (successes and
  // failures alike) for the 5-minute TTL; a new tap uses a new key.
  // Store failures degrade to plain execution with a warning — the
  // idempotency store must never block a legitimate opening.
  const replayResponse = (record: OpenIdempotencyRecord): Response =>
    new Response(record.body, {
      status: record.status,
      headers: { "Content-Type": "application/json", "Idempotent-Replay": "true" },
    });

  return await withGuestEntityLock(`${slug}:${entity_id}`, async () => {
    if (idempotencyKey && idempotencyFingerprint) {
      let existing: OpenIdempotencyRecord | null = null;
      try {
        existing = await getOpenIdempotencyRecord(idempotencyKey);
      } catch (e) {
        console.warn(
          `llave open: idempotency lookup failed (${(e as Error).message || e}); proceeding without replay for this attempt`,
        );
      }
      if (existing) {
        if (existing.fingerprint !== idempotencyFingerprint) {
          return json(
            { error: "Idempotency-Key already used with a different payload", code: "idempotency_conflict" },
            409,
          );
        }
        return replayResponse(existing);
      }
    }

    const response = await executeOpen();

    if (idempotencyKey && idempotencyFingerprint) {
      try {
        await putOpenIdempotencyRecord({
          key: idempotencyKey,
          fingerprint: idempotencyFingerprint,
          guestSlug: slug,
          entityId: entity_id,
          status: response.status,
          body: await response.clone().text(),
        });
      } catch (e) {
        // Cross-process race (the PK winner stored first) or store failure:
        // replay the winner when it matches this payload, else keep the
        // freshly executed response. In-process twins cannot reach here —
        // the lock above serializes them onto the lookup path.
        let winner: OpenIdempotencyRecord | null = null;
        try {
          winner = await getOpenIdempotencyRecord(idempotencyKey);
        } catch {}
        if (winner && winner.fingerprint === idempotencyFingerprint) {
          return replayResponse(winner);
        }
        console.warn(
          `llave open: idempotency store failed (${(e as Error).message || e}); response returned without replay protection`,
        );
      }
    }
    return response;
  });
};
