import type { APIRoute } from "astro";
import {
  getGuestBySlug,
  getGuestEntities,
  getGuestEntityGrant,
  isGrantExhausted,
  consumeGuestEntityUse,
  getAllEntities,
  isDeviceRegistered,
  getDeviceLabel,
  isGuestAccessValid,
  logGuestAccess,
  getGuestCredentialByCredentialId,
  touchGuestCredential,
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
  resolveHaConfig,
  callHaAction,
  haActionCode,
  fetchHaStates,
  expectedStateAfter,
  verifyHaAction,
  VERIFY_TIMEOUTS,
  openRateLimiter,
  ensureTrustedProxies,
  getClientIp,
  json,
} from "@/shared/giltza";
import { notifyOpenResult } from "@/shared/admin-notify";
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

  const fail = async (status: number, error: string, code: string) => {
    try {
      await logGuestAccess({ guestSlug: slug, entityId: entity_id, success: false, ip, errorCode: code, deviceLabel });
    } catch {}
    // B08: admin notification for relevant motive codes only (helper
    // filters); never throws and never changes this response.
    await notifyOpenResult({ slug, entityId: entity_id, success: false, code, deviceLabel });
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

    const entities = await getAllEntities();
    const entity = entities.find((e) => e.entity_id === entity_id);
    if (!entity) {
      return fail(404, "Entity not found", "not_found");
    }

    const { url, token } = await resolveHaConfig();
    if (!token) {
      try {
        await logGuestAccess({ guestSlug: slug, entityId: entity_id, success: false, ip, errorCode: "ha_token_missing", deviceLabel });
      } catch {}
      // B08: relevant failure (no effective HA token) — notify, best effort.
      // (No HA call is possible without a token; this resolves to false.)
      await notifyOpenResult({ slug, entityId: entity_id, success: false, code: "ha_token_missing", deviceLabel });
      return json({ error: "HA token is not set", code: "ha_token_missing" }, 500);
    }
    // Re-check the counter right before acting. Under the B11 lock this pair
    // of checks is race-free in-process; across processes the atomic
    // consume below remains the last line of defence.
    const fresh = await getGuestEntityGrant(slug, entity.id);
    if (!fresh) {
      return fail(403, "Entity not granted to this guest", "entity_not_granted");
    }
    if (isGrantExhausted(fresh)) {
      return fail(403, "Entity usage limit reached", "entity_exhausted");
    }

    // B05: capture the prior state ONLY when this domain/service has a
    // reliable expected post-state (momentary domains skip the fetch). Best
    // effort under a short cap — a slow states endpoint degrades the
    // verification below, it never blocks or delays the actuation itself.
    const expected = expectedStateAfter(entity.domain, entity.service);
    let priorState: string | null = null;
    if (expected) {
      const pre = await fetchHaStates(url, token, VERIFY_TIMEOUTS.priorFetchMs);
      priorState = pre?.find((s) => s.entity_id === entity_id)?.state ?? null;
    }

    // B10: stored payload (JSON text, validated at save) merges into the
    // service body under entity_id. Unparseable stored values degrade to
    // no payload — opening never fails because of payload contents.
    let serviceData: Record<string, unknown> | null = null;
    if (typeof (entity as any).payload === "string" && (entity as any).payload) {
      try {
        const parsedPayload = JSON.parse((entity as any).payload);
        if (parsedPayload && typeof parsedPayload === "object" && !Array.isArray(parsedPayload)) {
          serviceData = parsedPayload;
        }
      } catch {}
    }

    // Exactly ONE actuation. Verification afterwards only reads state.
    const result = await callHaAction(url, token, entity_id, entity.domain, entity.service, undefined, serviceData);

    let verified = false;
    if (result.success) {
      verified = (
        await verifyHaAction(url, token, entity_id, entity.domain, entity.service, priorState)
      ).verified;
    }

    try {
      // B01+B06+B05 audit code: fine ha_* on failure; on success the row keeps
      // registering as before (success flag) plus ok_verified /
      // ok_unverified so Activity/B03 can tell the two apart.
      await logGuestAccess({
        guestSlug: slug,
        entityId: entity_id,
        success: result.success,
        ip,
        errorCode: result.success ? (verified ? "ok_verified" : "ok_unverified") : haActionCode(result),
        deviceLabel,
      });
    } catch {}
    // B08: notify the admin about this attempt (success carries the B05
    // verification result; failures notify only for relevant codes). Awaited
    // but fully swallowed inside the helper (3s cap) — it can only delay the
    // response, never block or invalidate the opening, which already happened.
    await notifyOpenResult({
      slug,
      entityId: entity_id,
      success: result.success,
      code: result.success ? (verified ? "ok_verified" : "ok_unverified") : haActionCode(result),
      verified,
      deviceLabel,
    });
    if (result.success) {
      try {
        // Atomic conditional consume (unchanged): even across processes a
        // lost race leaves the counter capped instead of overshooting. The
        // door already opened, so report success and warn server-side. In
        // the single-process add-on the B11 lock above already prevents the
        // concurrent twin from actuating at all.
        const consumed = await consumeGuestEntityUse(slug, entity.id);
        if (consumed !== "ok") {
          console.warn(
            `llave open: use not counted (${consumed}) for ${slug} / ${entity_id} — limit reached concurrently`,
          );
        }
      } catch {}
    }

    if (!result.success) {
      // B06: fine code + HA excerpt stay server-side only (audit log above +
      // this trace). The guest gets a generic message and generic code — no
      // HTTP status, no HA response body, nothing about tokens/entities.
      const fineCode = haActionCode(result);
      console.error(`llave open failed [${fineCode}]: ${entity.domain}/${entity.service} ${entity_id}: ${result.error}`);
      return json({ success: false, error: "Home Assistant could not complete the action", code: "ha_error" }, 500);
    }
    // B05 response contract: `verified` (boolean) + `verification`
    // ("verified" | "accepted_unverified"). Accepted-but-unverified is still
    // a 200 — HA took the action; we just could not observe the new state.
    return json({ ...result, verified, verification: verified ? "verified" : "accepted_unverified" }, 200);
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
