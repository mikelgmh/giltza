import { createHash, timingSafeEqual } from "node:crypto";
import {
  getGuestBySlug,
  getGuestEntities,
  isGuestAccessValid,
  logGuestAccess,
  getOpenRequestById,
  claimOpenRequestApproval,
  denyOpenRequest,
  expireOpenRequest,
  storeOpenRequestResult,
  isOpenRequestExpired,
  type OpenRequest,
  type OpenRequestDecidedBy,
} from "@/db";
import { getConfig } from "@/db/config";
import { getAdminUserId, isFromHa } from "./admin-auth";
import { authenticateApiToken } from "./api-auth";
import { actuateGuestOpen } from "./open-execution";
import { notifyOpenResult } from "./admin-notify";
import { json } from "./giltza";

/**
 * Approval decisions (approve/deny a pending open request) and their auth:
 * 1. Admin session / HA ingress (the console fallback) -> `console`.
 * 2. The dedicated approval callback secret generated when Giltza created
 *    the HA automation (only its SHA-256 hash is stored, in config key
 *    `approval_callback_secret_hash`; the plaintext lives only in the HA
 *    automation config Giltza created) -> `mobile_automation`.
 * 3. A write-scope Bearer API token (the manual HA automation path, token
 *    kept in HA secrets) -> `mobile_automation`. Read tokens are rejected
 *    by `authenticateApiToken(…, "write")` with `forbidden_scope`.
 * The callback secret and write tokens are scoped to deciding open
 * requests ONLY — they cannot do anything else in Giltza.
 */
export const APPROVAL_CALLBACK_SECRET_CONFIG_KEY = "approval_callback_secret_hash";

export function hashApprovalCallbackSecret(secret: string): string {
  return createHash("sha256").update(secret).digest("hex");
}

export async function verifyApprovalCallbackSecret(secret: string): Promise<boolean> {
  if (!secret) return false;
  const stored = (await getConfig(APPROVAL_CALLBACK_SECRET_CONFIG_KEY).catch(() => null))?.trim();
  if (!stored) return false;
  const a = Buffer.from(hashApprovalCallbackSecret(secret), "hex");
  const b = Buffer.from(stored, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export type ApprovalAuthResult =
  | { ok: true; decidedBy: OpenRequestDecidedBy }
  | { ok: false; response: Response };

export async function authorizeApprovalDecision(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<ApprovalAuthResult> {
  if ((await isFromHa(request, clientAddress)) || (await getAdminUserId(request, cookies, clientAddress))) {
    return { ok: true, decidedBy: "console" };
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return { ok: false, response: json({ error: "Forbidden", code: "forbidden" }, 403) };
  }
  const presented = match[1]!.trim();
  if (await verifyApprovalCallbackSecret(presented).catch(() => false)) {
    return { ok: true, decidedBy: "mobile_automation" };
  }
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return { ok: false, response: auth.response };
  return { ok: true, decidedBy: "mobile_automation" };
}

/** Public result view of an approved request (null until execution stored). */
export function openRequestResultView(req: OpenRequest): Record<string, unknown> | null {
  if (req.status !== "approved") return null;
  if (req.openErrorCode === null && req.openVerification === null) return null; // claimed, executing
  const success =
    req.openErrorCode === "ok_verified" || req.openErrorCode === "ok_unverified" || req.openVerification !== null
      ? req.openErrorCode === null || req.openErrorCode === "ok_verified" || req.openErrorCode === "ok_unverified"
      : false;
  return {
    success,
    verified: req.openVerified,
    verification: req.openVerification,
    code: req.openErrorCode,
  };
}

export function toOpenRequestPublic(req: OpenRequest): Record<string, unknown> {
  return {
    id: req.id,
    status: req.status,
    guestSlug: req.guestSlug,
    entityId: req.entityId,
    deviceLabel: req.deviceLabel,
    expiresAt: req.expiresAt,
    createdAt: req.createdAt,
    decidedAt: req.decidedAt,
    decidedBy: req.decidedBy,
    result: openRequestResultView(req),
  };
}

// Per-request in-process mutex: a double approve (console + phone racing,
// HA automation retry) serializes so execution happens exactly once; the
// loser then reads the stored result. The conditional DB claim in
// claimOpenRequestApproval is the cross-process backstop.
const decisionLockTails = new Map<string, Promise<void>>();

async function withDecisionLock<T>(key: string, fn: () => Promise<T>): Promise<T> {
  const prev = decisionLockTails.get(key) ?? Promise.resolve();
  let release!: () => void;
  const mine = new Promise<void>((resolve) => {
    release = resolve;
  });
  const tail = prev.then(() => mine);
  decisionLockTails.set(key, tail);
  await prev;
  try {
    return await fn();
  } finally {
    release();
    if (decisionLockTails.get(key) === tail) decisionLockTails.delete(key);
  }
}

export interface DecideResult {
  status: number;
  body: Record<string, unknown>;
}

/**
 * Approve or deny one open request. Terminal states are idempotent where
 * safe: re-approving an approved request returns its stored result without
 * re-actuating; re-denying a denied request is a no-op success. Approving
 * past expiry marks the request expired and is rejected; deny of an
 * approved request (and approve of a denied one) is a 409 conflict.
 */
export async function decideOpenRequest(
  id: number,
  decision: "approve" | "deny",
  decidedBy: OpenRequestDecidedBy,
): Promise<DecideResult> {
  return withDecisionLock(`open-request:${id}`, async () => {
    let req = await getOpenRequestById(id);
    if (!req) {
      return { status: 404, body: { error: "Open request not found", code: "request_not_found" } };
    }
    // Lazy expiry: a pending request past its TTL can no longer be decided.
    if (req.status === "pending" && isOpenRequestExpired(req)) {
      await expireOpenRequest(req.id);
      req = (await getOpenRequestById(id)) ?? req;
    }

    if (decision === "deny") {
      if (req.status === "pending") {
        await denyOpenRequest(req.id, decidedBy);
        const updated = await getOpenRequestById(id);
        return { status: 200, body: toOpenRequestPublic(updated ?? req) };
      }
      if (req.status === "denied") {
        return { status: 200, body: toOpenRequestPublic(req) };
      }
      if (req.status === "expired") {
        return { status: 409, body: { error: "Open request has expired", code: "request_expired", ...toOpenRequestPublic(req) } };
      }
      return { status: 409, body: { error: "Open request already decided", code: "request_not_pending", ...toOpenRequestPublic(req) } };
    }

    // approve
    if (req.status === "approved") {
      return { status: 200, body: toOpenRequestPublic(req) };
    }
    if (req.status === "denied") {
      return { status: 409, body: { error: "Open request already decided", code: "request_not_pending", ...toOpenRequestPublic(req) } };
    }
    if (req.status === "expired") {
      return { status: 409, body: { error: "Open request has expired", code: "request_expired", ...toOpenRequestPublic(req) } };
    }

    const claimed = await claimOpenRequestApproval(req.id, decidedBy);
    if (!claimed) {
      // Lost a cross-process race: report the winner's stored state.
      const fresh = await getOpenRequestById(id);
      return { status: 200, body: toOpenRequestPublic(fresh ?? req) };
    }

    // Re-validate at execution time (the guest may have been revoked or the
    // grant exhausted since the request was created). Device/passkey/geo
    // were proven at REQUEST time and are not re-checked: a passkey
    // assertion is single-use and was already consumed then.
    const guest = await getGuestBySlug(req.guestSlug);
    const preFail = async (code: string, error: string): Promise<DecideResult> => {
      try {
        await logGuestAccess({
          guestSlug: req!.guestSlug,
          entityId: req!.entityId,
          success: false,
          ip: req!.ip,
          errorCode: code,
          deviceLabel: req!.deviceLabel,
        });
      } catch {}
      await notifyOpenResult({ slug: req!.guestSlug, entityId: req!.entityId, success: false, code, deviceLabel: req!.deviceLabel });
      await storeOpenRequestResult(req!.id, { verified: null, verification: null, errorCode: code });
      const updated = await getOpenRequestById(req!.id);
      return { status: 200, body: { ...toOpenRequestPublic(updated ?? req!), result: { success: false, verified: null, verification: null, code } } };
    };

    if (!guest) return preFail("guest_not_found", "Guest not found");
    if (!guest.active) return preFail("guest_inactive", "Access not valid");
    if (!isGuestAccessValid(guest, new Date())) {
      const raw = guest.expiresAt ?? null;
      const exp = raw ? new Date(raw.includes("T") ? raw : raw.replace(" ", "T")) : null;
      if (exp && !Number.isNaN(exp.getTime()) && new Date() > exp) {
        return preFail("guest_expired", "Access not valid");
      }
      return preFail("outside_schedule", "Access not valid");
    }
    const grants = await getGuestEntities(req.guestSlug);
    const grant = grants.find((g) => g.entityId === req.entityId);
    if (!grant) return preFail("entity_not_granted", "Entity not granted to this guest");
    if (grant.remaining !== null && grant.remaining <= 0) {
      return preFail("entity_exhausted", "Entity usage limit reached");
    }

    const acted = await actuateGuestOpen({
      slug: req.guestSlug,
      entityId: req.entityId,
      ip: req.ip ?? "unknown",
      deviceLabel: req.deviceLabel,
    });
    await storeOpenRequestResult(req.id, {
      verified: typeof acted.body.verified === "boolean" ? acted.body.verified : null,
      verification: typeof acted.body.verification === "string" ? acted.body.verification : null,
      errorCode: acted.code,
    });
    const updated = await getOpenRequestById(id);
    return {
      status: 200,
      body: {
        ...toOpenRequestPublic(updated ?? req),
        result: {
          success: acted.status === 200,
          verified: typeof acted.body.verified === "boolean" ? acted.body.verified : null,
          verification: typeof acted.body.verification === "string" ? acted.body.verification : null,
          code: typeof acted.body.code === "string" ? acted.body.code : acted.code,
        },
      },
    };
  });
}
