import type { APIRoute } from "astro";
import {
  countGuestCredentials,
  countGuestDevices,
  createGuestCredential,
  getGuestBySlug,
  getGuestCredentialByCredentialId,
  getGuestEntities,
  registerDevice,
  touchGuestCredential,
} from "@/db";
import { notifyFirstDeviceBind } from "@/shared/admin-notify";
import { resolveRequestNotifyLang } from "@/shared/notify-i18n";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { isFirstBindExpired } from "@/shared/guest-api";
import { isUniqueViolation, withGuestBindLock } from "@/shared/guest-bind-lock";
import { parseUserAgent } from "@/shared/user-agent";
import { deviceBindRateLimiter } from "@/shared/rate-limit";
import { verifyAuthentication, verifyRegistration, WebAuthnError } from "@/shared/webauthn";

/**
 * PUBLIC endpoint: verifies a passkey attestation and stores its public key.
 *
 * Authorization to enroll (the passkey REPLACES the multi-device password
 * as the enrollment proof — the link alone is never enough after the first
 * credential exists):
 * - First credential: only inside the 5-minute first-bind window.
 * - Additional credentials: the body must carry `assertion` + `entity_id` —
 *   a fresh authentication assertion (challenge from
 *   `authentication-options`) signed by an ALREADY-ENROLLED credential of
 *   this access, i.e. the same passkey that was originally linked. Without
 *   that proof enrollment is refused, so a leaked link cannot be used to
 *   register an attacker's passkey on a new device.
 */
const postRegister: APIRoute = async ({ params, request, clientAddress }) => {
  await ensureTrustedProxies();
  const ip = getClientIp(request, clientAddress);
  const limited = deviceBindRateLimiter.check(`webauthn-reg:${ip}`);
  if (!limited.allowed) {
    return json({ error: "Too many attempts", code: "rate_limited", retryAfter: limited.retryAfter }, 429);
  }

  const slug = params.slug;
  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);

  const guest = await getGuestBySlug(slug);
  if (!guest) return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  if (!guest.requirePasskey) {
    return json({ error: "This access does not use passkeys", code: "passkey_not_required" }, 403);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const response = body?.response ?? body?.webauthn;
  // `response` (the new credential attestation) may be absent only for
  // assertion-only linking in the linking-only tier — handled in the
  // enrolled branch below. Every other path requires it.
  // Linking-only tier (passkey proves enrollment, openings use deviceKey):
  // the browser's deviceKey must ride along so this same authorized linking
  // can bind it atomically-ish below. Validate before storing anything.
  const linkDeviceKey = typeof body?.deviceKey === "string" ? body.deviceKey : "";
  if (!guest.requirePasskeyToOpen && (linkDeviceKey.length < 8 || linkDeviceKey.length > 512)) {
    return json({ error: "deviceKey required", code: "invalid_body" }, 400);
  }

  const enrolled = await countGuestCredentials(slug);
  if (enrolled === 0) {
    if (await isFirstBindExpired(guest)) {
      return json({ error: "Link activation window expired", code: "bind_window_expired" }, 403);
    }
    if (!response || typeof response !== "object") {
      return json({ error: "Passkey registration required", code: "passkey_required" }, 403);
    }
  } else {
    // Additional enrollment: require a fresh assertion from an
    // already-enrolled credential (the same passkey originally linked).
    // This is the exact replacement for the multi-device password.
    const assertion = body?.assertion;
    const entityId = typeof body?.entity_id === "string" ? body.entity_id.trim() : "";
    if (!assertion || typeof assertion !== "object" || !entityId) {
      return json(
        { error: "Linking another device requires confirming with the already-linked passkey", code: "passkey_existing_required" },
        403,
      );
    }
    const grants = await getGuestEntities(slug);
    if (!grants.some((g) => g.entityId === entityId)) {
      return json({ error: "Entity not granted to this guest", code: "entity_not_granted" }, 403);
    }
    const assertionCredentialId = typeof assertion.id === "string" ? assertion.id : "";
    const existingCredential = assertionCredentialId
      ? await getGuestCredentialByCredentialId(assertionCredentialId)
      : null;
    if (!existingCredential || existingCredential.guestSlug !== slug) {
      return json({ error: "Passkey invalid", code: "passkey_invalid" }, 403);
    }
    try {
      const { newCounter } = await verifyAuthentication({
        slug,
        entityId,
        response: assertion,
        credential: existingCredential,
      });
      await touchGuestCredential(existingCredential.credentialId, newCounter);
    } catch (e) {
      const code = e instanceof WebAuthnError ? e.code : "passkey_invalid";
      return json({ error: "Passkey assertion could not be verified", code }, 403);
    }
    // Assertion-only linking (linking-only tier, same/synced authenticator
    // already holds the credential): bind the deviceKey under this proven
    // assertion without creating a new credential row.
    if (!response || typeof response !== "object") {
      if (guest.requirePasskeyToOpen) {
        return json({ error: "Passkey registration required", code: "passkey_required" }, 403);
      }
      const boundBefore = await countGuestDevices(slug);
      await registerDevice(slug, linkDeviceKey, {
        ip,
        userAgent: request.headers.get("user-agent"),
      });
      if (boundBefore === 0) {
        await notifyFirstDeviceBind({
          slug,
          guestName: guest.name,
          lang: resolveRequestNotifyLang(request.headers),
        });
      }
      return json({ success: true, credentialId: existingCredential.credentialId }, 201);
    }
  }

  let verified;
  try {
    verified = await verifyRegistration({ slug, response });
  } catch (e) {
    const code = e instanceof WebAuthnError ? e.code : "passkey_invalid";
    return json({ error: "Passkey registration could not be verified", code }, 403);
  }

  if (await getGuestCredentialByCredentialId(verified.credentialId)) {
    return json({ error: "This passkey is already registered", code: "passkey_already_registered" }, 409);
  }

  // T3 belt-and-braces (the per-slug lock above already serializes this
  // in-process): a first-bind attempt that started at enrolled==0 must
  // never insert once another credential exists for the slug.
  if (enrolled === 0 && (await countGuestCredentials(slug)) > 0) {
    return json(
      { error: "This access already has a passkey enrolled", code: "passkey_existing_required" },
      403,
    );
  }

  const { browser, os } = parseUserAgent(request.headers.get("user-agent") ?? "");
  const label = `${browser} · ${os}`.trim().slice(0, 120) || null;

  try {
    await createGuestCredential({
      guestSlug: slug,
      credentialId: verified.credentialId,
      publicKey: verified.publicKey,
      counter: verified.counter,
      transports: verified.transports,
      deviceType: verified.deviceType,
      backedUp: verified.backedUp,
      label,
    });
  } catch (e) {
    // T3: a lost uniqueness race (same credentialId inserted by a twin,
    // in-process or cross-process) is already-registered, never a 500.
    if (isUniqueViolation(e)) {
      return json({ error: "This passkey is already registered", code: "passkey_already_registered" }, 409);
    }
    throw e;
  }
  // Linking-only tier: bind the browser deviceKey under the same passkey
  // authorization that just enrolled/asserted the credential. Openings on
  // this browser will authorize with it (no per-open prompt).
  if (!guest.requirePasskeyToOpen && linkDeviceKey) {
    const boundBefore = await countGuestDevices(slug);
    await registerDevice(slug, linkDeviceKey, {
      ip,
      userAgent: request.headers.get("user-agent"),
    });
    if (boundBefore === 0) {
      await notifyFirstDeviceBind({
        slug,
        guestName: guest.name,
        lang: resolveRequestNotifyLang(request.headers),
      });
    }
  }
  return json({ success: true, credentialId: verified.credentialId }, 201);
};

/**
 * T3: same per-slug lock as the legacy device bind (shared module, so a
 * deviceKey bind and a passkey enrollment for the same slug also serialize
 * against each other). The twin re-reads `enrolled` inside the lock:
 * exactly one concurrent first enrollment wins; the other falls into the
 * already-enrolled branch and is refused without storing anything.
 */
export const POST: APIRoute = async (ctx) => {
  const slug = (ctx as { params?: { slug?: string } }).params?.slug;
  if (!slug) return postRegister(ctx);
  return withGuestBindLock(slug, () => postRegister(ctx));
};
