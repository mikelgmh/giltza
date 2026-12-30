import {
  getAllEntities,
  getGuestEntityGrant,
  isGrantExhausted,
  consumeGuestEntityUse,
  logGuestAccess,
} from "@/db";
import {
  resolveHaConfig,
  callHaAction,
  haActionCode,
  fetchHaStates,
  expectedStateAfter,
  verifyHaAction,
  VERIFY_TIMEOUTS,
} from "./giltza";
import { notifyOpenResult } from "./admin-notify";

/**
 * The single actuation path shared by direct opening (POST /api/giltza/open)
 * and approval-mode execution (an approved open request): entity lookup,
 * HA token check, fresh grant re-check, prior-state capture, exactly ONE
 * HA service call, B05 verification, audit log, admin notification and the
 * atomic use-consume — in exactly the order open.ts has always run them.
 * Authorization checks that differ per entry point (device/passkey/geo at
 * tap time for direct opens; the same checks at REQUEST time plus admin
 * approval for approval mode) stay with the callers and must run BEFORE
 * this function; it never re-verifies a passkey assertion.
 */
export interface ActuateOpenResult {
  status: number;
  body: Record<string, unknown>;
  /** Stable outcome code (ok_verified / ok_unverified / ha_* / motive). */
  code: string;
}

export async function actuateGuestOpen(params: {
  slug: string;
  entityId: string;
  ip: string;
  deviceLabel: string | null;
  /**
   * Notification language signal from the HTTP caller that triggered this
   * actuation (direct open: the guest browser; approval execution: the
   * approving browser). Absent resolves to the default locale in the
   * notify builder; the door name comes from the entity record loaded
   * here, never from the caller.
   */
  lang?: string | null;
}): Promise<ActuateOpenResult> {
  const { slug, entityId, ip, deviceLabel, lang } = params;

  // Filled in once the entity record is loaded below (the early `fail`
  // for a missing entity stays on the entity_id fallback in the builder).
  let notifyEntityName: string | null = null;

  const fail = async (status: number, error: string, code: string): Promise<ActuateOpenResult> => {
    try {
      await logGuestAccess({ guestSlug: slug, entityId, success: false, ip, errorCode: code, deviceLabel });
    } catch {}
    await notifyOpenResult({ slug, entityId, entityName: notifyEntityName, lang, success: false, code, deviceLabel });
    return { status, body: { error, code }, code };
  };

  const entities = await getAllEntities();
  const entity = entities.find((e) => e.entity_id === entityId);
  if (!entity) {
    return fail(404, "Entity not found", "not_found");
  }
  notifyEntityName = entity.name;

  const { url, token } = await resolveHaConfig();
  if (!token) {
    try {
      await logGuestAccess({ guestSlug: slug, entityId, success: false, ip, errorCode: "ha_token_missing", deviceLabel });
    } catch {}
    // Relevant failure (no effective HA token) — notify, best effort.
    // (No HA call is possible without a token; this resolves to false.)
    await notifyOpenResult({ slug, entityId, entityName: entity.name, lang, success: false, code: "ha_token_missing", deviceLabel });
    return { status: 500, body: { error: "HA token is not set", code: "ha_token_missing" }, code: "ha_token_missing" };
  }
  // Re-check the counter right before acting. Under the caller's lock this
  // pair of checks is race-free in-process; across processes the atomic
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
    priorState = pre?.find((s) => s.entity_id === entityId)?.state ?? null;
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
  const result = await callHaAction(url, token, entityId, entity.domain, entity.service, undefined, serviceData);

  let verified = false;
  if (result.success) {
    verified = (
      await verifyHaAction(url, token, entityId, entity.domain, entity.service, priorState)
    ).verified;
  }

  const code = result.success ? (verified ? "ok_verified" : "ok_unverified") : haActionCode(result);
  try {
    // B01+B06+B05 audit code: fine ha_* on failure; on success the row keeps
    // registering as before (success flag) plus ok_verified /
    // ok_unverified so Activity/B03 can tell the two apart.
    await logGuestAccess({
      guestSlug: slug,
      entityId,
      success: result.success,
      ip,
      errorCode: code,
      deviceLabel,
    });
  } catch {}
  // B08: notify the admin about this attempt (success carries the B05
  // verification result; failures notify only for relevant codes). Awaited
  // but fully swallowed inside the helper (3s cap) — it can only delay the
  // response, never block or invalidate the opening, which already happened.
  await notifyOpenResult({
    slug,
    entityId,
    entityName: entity.name,
    lang,
    success: result.success,
    code,
    verified,
    deviceLabel,
  });
  if (result.success) {
    try {
      // Atomic conditional consume (unchanged): even across processes a
      // lost race leaves the counter capped instead of overshooting. The
      // door already opened, so report success and warn server-side.
      const consumed = await consumeGuestEntityUse(slug, entity.id);
      if (consumed !== "ok") {
        console.warn(
          `llave open: use not counted (${consumed}) for ${slug} / ${entityId} — limit reached concurrently`,
        );
      }
    } catch {}
  }

  if (!result.success) {
    // B06: fine code + HA excerpt stay server-side only (audit log above +
    // this trace). The guest gets a generic message and generic code — no
    // HTTP status, no HA response body, nothing about tokens/entities.
    const fineCode = haActionCode(result);
    console.error(`llave open failed [${fineCode}]: ${entity.domain}/${entity.service} ${entityId}: ${result.error}`);
    return { status: 500, body: { success: false, error: "Home Assistant could not complete the action", code: "ha_error" }, code: fineCode };
  }
  // B05 response contract: `verified` (boolean) + `verification`
  // ("verified" | "accepted_unverified"). Accepted-but-unverified is still
  // a 200 — HA took the action; we just could not observe the new state.
  return {
    status: 200,
    body: { ...result, verified, verification: verified ? "verified" : "accepted_unverified" },
    code,
  };
}
