import {
  getGuestBySlug,
  getGuestEntities,
  getAllEntities,
  isGuestAccessValid,
  logGuestAccess,
  getOpenRequestById,
  cancelOpenRequest as cancelOpenRequestDb,
  claimOpenRequestApproval,
  denyOpenRequest,
  expireOpenRequest,
  storeOpenRequestResult,
  isOpenRequestExpired,
  verifyApprovalToken,
  listApprovalTokens,
  listOpenRequestsByStatus,
  countOpenRequestsByStatus,
  parseDbUtc,
  recordAdminAudit,
  type AuditActor,
  type OpenRequest,
  type OpenRequestDecidedBy,
  type OpenRequestListStatus,
} from "@/db";
import { getAdminUserId, isFromHa } from "./admin-auth";
import { haversineM } from "./geo";
import { parseUserAgent } from "./user-agent";
import { actuateGuestOpen } from "./open-execution";
import { notifyOpenResult, NOTIFY_FAILURE_CODES } from "./admin-notify";
import { json } from "./giltza";

/**
 * Approval decisions (approve/deny a pending open request) and their auth.
 * Exactly two modes remain:
 * 1. Admin session / HA ingress (the console Opening requests screen)
 *    -> `console`.
 * 2. The per-request approval token (`approval_link`): a random 32-byte
 *    credential generated at request creation, embedded only in the
 *    notification URI actions, stored here only as its SHA-256 hash. It
 *    authorizes ONE decision for that one request while it is pending
 *    and unexpired; afterwards (approved/denied/expired) it authorizes
 *    nothing. The former HA-automation callback secret and write-token
 *    paths were removed with the automation machinery: nothing external
 *    calls these endpoints anymore (the approval page POSTs the token
 *    directly), and a broad write token must not silently double as a
 *    door-opening credential.
 * 3. Phase 3 `api_token`: the dedicated `approve` API-token scope ONLY
 *    (POST /api/v1/open-requests/{id}/approve|deny and MCP
 *    approve_open_request/deny_open_request) -> `api_token` +
 *    `token:<id>`. Read/write tokens still cannot decide — the scope
 *    check lives in api-auth, never here.
 * Wrong/expired/used approval tokens always get the same generic 403
 * (`approval_link_invalid`) with no guest/entity details.
 */
export function approvalLinkInvalidResponse(): Response {
  return json({ error: "Invalid or expired approval link", code: "approval_link_invalid" }, 403);
}

/**
 * Resolve a presented approval token for one request. Tokens are
 * per-(request, notify target): when `notifyService` is given (the
 * approval page sends the device from its fragment), the hash is
 * checked ONLY against that target's row; without it, the token must
 * hash-match exactly one of the request's target rows and that row's
 * service becomes the attribution. Expiry is the request's own
 * `expiresAt` (created + 5 min, `>=` rejected) — tokens carry no TTL
 * of their own. Returns null (generic outcome) unless the request is
 * still pending/unexpired and the (request, target) binding matches.
 */
export async function resolvePendingApprovalRequest(
  id: number,
  presentedToken: string,
  notifyService?: string | null,
): Promise<{ request: OpenRequest; notifyService: string } | null> {
  if (!presentedToken) return null;
  let req = await getOpenRequestById(id).catch(() => null);
  if (!req) return null;
  if (req.status === "pending" && isOpenRequestExpired(req)) {
    await expireOpenRequest(req.id).catch(() => false);
    req = (await getOpenRequestById(id).catch(() => null)) ?? req;
  }
  if (req.status !== "pending") return null;
  const rows = await listApprovalTokens(id).catch(() => []);
  if (notifyService) {
    const row = rows.find((r) => r.notifyService === notifyService);
    if (!row || !verifyApprovalToken(presentedToken, row.tokenHash)) return null;
    return { request: req, notifyService: row.notifyService };
  }
  for (const row of rows) {
    if (verifyApprovalToken(presentedToken, row.tokenHash)) {
      return { request: req, notifyService: row.notifyService };
    }
  }
  return null;
}

export type ApprovalAuthResult =
  | { ok: true; decidedBy: OpenRequestDecidedBy; decidedVia?: string | null }
  | { ok: false; response: Response };

export async function authorizeApprovalDecision(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
  requestId?: number,
): Promise<ApprovalAuthResult> {
  if ((await isFromHa(request, clientAddress)) || (await getAdminUserId(request, cookies, clientAddress))) {
    return { ok: true, decidedBy: "console" };
  }
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  const presented = match?.[1]?.trim() ?? "";
  const service = (request.headers.get("x-approval-service") ?? "").trim() || null;
  if (presented && requestId !== undefined && Number.isInteger(requestId) && requestId > 0) {
    const resolved = await resolvePendingApprovalRequest(requestId, presented, service).catch(() => null);
    if (resolved) return { ok: true, decidedBy: "approval_link", decidedVia: resolved.notifyService };
  }
  return { ok: false, response: approvalLinkInvalidResponse() };
}

/**
 * Sanitized approval-page info for a valid approval token: only what the
 * page shows (guest name, door/entity name, device label, requested-at,
 * expiry). Null for wrong/expired/used tokens (generic response, no
 * details leak). Guest slug, IPs, geo and token hashes never leave.
 */
export async function getApprovalInfo(id: number, presentedToken: string, notifyService?: string | null): Promise<Record<string, unknown> | null> {
  const resolved = await resolvePendingApprovalRequest(id, presentedToken, notifyService).catch(() => null);
  if (!resolved) return null;
  const req = resolved.request;
  const guest = await getGuestBySlug(req.guestSlug).catch(() => null);
  let entityName: string | null = null;
  try {
    const entities = await getAllEntities();
    entityName = entities.find((e) => e.entity_id === req.entityId)?.name ?? null;
  } catch {}
  return {
    id: req.id,
    status: req.status,
    guestName: guest?.name ?? null,
    entityId: req.entityId,
    entityName: entityName ?? req.entityId,
    deviceLabel: req.deviceLabel,
    requestedAt: req.createdAt,
    expiresAt: req.expiresAt,
    expiresAtMs: parseDbUtc(req.expiresAt)?.getTime() ?? null,
    approvalService: resolved.notifyService,
  };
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

/**
 * Wire status for the GUEST polling endpoint only (derived, never stored:
 * the DB/admin/API views keep the raw `approved`). Approval is claimed
 * (status `approved`) BEFORE the HA actuation runs and its result is
 * stored, so a guest poll in that window would otherwise read
 * approved-without-result and older clients treated it as a completed
 * (failed) request. While execution is in flight the guest surface
 * reports `executing` with `result: null`: an in-progress state, never a
 * terminal one — only a stored result ends polling as success/failure.
 * The current guest client also treats legacy `approved`+null as
 * in-progress, so mixed-version behaviour is safe either way.
 */
export function openRequestPollingStatus(req: OpenRequest): string {
  if (req.status === "approved" && openRequestResultView(req) === null) return "executing";
  return req.status;
}

/**
 * Admin-console view of a request (solicitudes screen): the public fields
 * PLUS the request context an authorised admin may see — client IP, browser
 * /OS parsed from the stored User-Agent, and (only when the access has
 * geofencing enabled) the GPS fix captured at request time with its
 * distance to the access point. Coordinates are NEVER included when the
 * access has geofencing off, even if a legacy row stored some. This view
 * must only be serialized behind an admin session / HA ingress: the guest
 * polling and approval-link responses keep using `toOpenRequestPublic` /
 * `getApprovalInfo`, which expose none of this.
 */
export function toOpenRequestAdminView(
  req: OpenRequest,
  ctx: {
    guestName?: string | null;
    entityName?: string | null;
    hasGeo?: boolean;
    geoLat?: number | null;
    geoLng?: number | null;
  } = {},
): Record<string, unknown> {
  const { browser, os } = parseUserAgent(req.userAgent ?? "");
  const hasGeo = Boolean(ctx.hasGeo);
  const lat = hasGeo ? req.geoLat : null;
  const lng = hasGeo ? req.geoLng : null;
  const hasCoords =
    hasGeo &&
    typeof lat === "number" && Number.isFinite(lat) &&
    typeof lng === "number" && Number.isFinite(lng);
  const centerLat = typeof ctx.geoLat === "number" && Number.isFinite(ctx.geoLat) ? ctx.geoLat : null;
  const centerLng = typeof ctx.geoLng === "number" && Number.isFinite(ctx.geoLng) ? ctx.geoLng : null;
  return {
    ...toOpenRequestPublic(req),
    guestName: ctx.guestName ?? null,
    entityName: ctx.entityName ?? null,
    ip: req.ip,
    browser,
    os,
    hasGeo,
    geoLat: hasCoords ? lat : null,
    geoLng: hasCoords ? lng : null,
    geoAccuracy: hasCoords ? req.geoAccuracy : null,
    distanceM:
      hasCoords && centerLat !== null && centerLng !== null
        ? Math.round(haversineM({ lat: centerLat, lng: centerLng }, { lat: lat as number, lng: lng as number }))
        : null,
  };
}

function expiresInSeconds(req: OpenRequest, now: Date = new Date()): number | null {
  const exp = parseDbUtc(req.expiresAt);
  return exp ? Math.max(0, Math.floor((exp.getTime() - now.getTime()) / 1000)) : null;
}

/**
 * Phase 1C read-scope view (v1/MCP): the sanitised public shape — guest and
 * door names, requested-at, countdown and status. NO guest slug (it is a
 * bearer credential, stripped for read tokens everywhere else too), NO IP,
 * NO user-agent, NO geo of any kind.
 */
export function toOpenRequestReadView(
  req: OpenRequest,
  ctx: { guestName?: string | null; entityName?: string | null } = {},
): Record<string, unknown> {
  return {
    id: req.id,
    status: req.status,
    guestName: ctx.guestName ?? null,
    entityId: req.entityId,
    entityName: ctx.entityName ?? null,
    deviceLabel: req.deviceLabel,
    createdAt: req.createdAt,
    expiresAt: req.expiresAt,
    expiresInSeconds: expiresInSeconds(req),
    decidedAt: req.decidedAt,
    decidedBy: req.decidedBy,
    decidedVia: req.decidedVia,
    result: openRequestResultView(req),
  };
}

/**
 * Phase 1C write-scope view (v1/MCP): the console admin view (IP, parsed
 * browser/OS, geo ONLY when the access has geofencing enabled — gating
 * inherited from `toOpenRequestAdminView`) plus the raw user-agent string
 * and the countdown. This is a read-only listing: nothing here approves,
 * denies or opens anything (that stays console/approval-link only).
 */
export function toOpenRequestWriteView(
  req: OpenRequest,
  ctx: {
    guestName?: string | null;
    entityName?: string | null;
    hasGeo?: boolean;
    geoLat?: number | null;
    geoLng?: number | null;
  } = {},
): Record<string, unknown> {
  return {
    ...toOpenRequestAdminView(req, ctx),
    userAgent: req.userAgent,
    expiresInSeconds: expiresInSeconds(req),
  };
}

/**
 * Paginated open-request listing behind GET /api/v1/open-requests and MCP
 * `list_open_requests`. Read scope gets the sanitised view; write scope the
 * admin-gated view. Read-only by design (Phase 1C): no decision paths.
 */
export async function listOpenRequestsForApi(opts: {
  status: OpenRequestListStatus;
  limit: number;
  offset: number;
  scope: "read" | "write";
}): Promise<{ rows: Record<string, unknown>[]; total: number }> {
  const [requests, total, entities] = await Promise.all([
    listOpenRequestsByStatus(opts.status, opts.limit, opts.offset),
    countOpenRequestsByStatus(opts.status),
    getAllEntities().catch(() => []),
  ]);
  const entityNameById = new Map(entities.map((e) => [e.entity_id, e.name] as const));
  const guestCache = new Map<string, Awaited<ReturnType<typeof getGuestBySlug>>>();
  const rows: Record<string, unknown>[] = [];
  for (const req of requests) {
    if (!guestCache.has(req.guestSlug)) {
      guestCache.set(req.guestSlug, await getGuestBySlug(req.guestSlug).catch(() => null));
    }
    const guest = guestCache.get(req.guestSlug) ?? null;
    const ctx = {
      guestName: guest?.name ?? null,
      entityName: entityNameById.get(req.entityId) ?? null,
      hasGeo: Boolean(guest?.hasGeo),
      geoLat: guest?.geoLat ?? null,
      geoLng: guest?.geoLng ?? null,
    };
    rows.push(opts.scope === "write" ? toOpenRequestWriteView(req, ctx) : toOpenRequestReadView(req, ctx));
  }
  return { rows, total };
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
    decidedVia: req.decidedVia,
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
  decidedVia?: string | null,
  /**
   * Notification language signal from the deciding HTTP request (the
   * approver's browser `lang` cookie / Accept-Language, resolved by the
   * approve endpoint). Execution-time notifications reuse it; absent
   * resolves to the default locale in the notify builder.
   */
  lang?: string | null,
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
        await denyOpenRequest(req.id, decidedBy, decidedVia ?? null);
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
    // Phase 4B: a guest-cancelled request is terminal — approval tokens die
    // with it and nothing may resurrect or execute it.
    if (req.status === "denied" || req.status === "cancelled") {
      return { status: 409, body: { error: "Open request already decided", code: "request_not_pending", ...toOpenRequestPublic(req) } };
    }
    if (req.status === "expired") {
      return { status: 409, body: { error: "Open request has expired", code: "request_expired", ...toOpenRequestPublic(req) } };
    }

    const claimed = await claimOpenRequestApproval(req.id, decidedBy, decidedVia ?? null);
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
      let entityName: string | null = null;
      if (NOTIFY_FAILURE_CODES.has(code)) {
        try {
          entityName = (await getAllEntities()).find((e) => e.entity_id === req!.entityId)?.name ?? null;
        } catch {}
      }
      await notifyOpenResult({ slug: req!.guestSlug, entityId: req!.entityId, entityName, lang, success: false, code, deviceLabel: req!.deviceLabel });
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
      lang,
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

/**
 * Phase 3 audited decision for the `approve` API-token scope: delegates to
 * `decideOpenRequest` with `decidedBy="api_token"` / `decidedVia="token:<id>"`
 * (token id only, never the token) and writes exactly one
 * `open_request.approve` / `open_request.deny` audit row per successful
 * TRANSITION. Idempotent replays (already decided) and rejections (404,
 * expired, conflict) write none. Execution stays exactly-once inside
 * `decideOpenRequest` — this wrapper only observes before/after status.
 */
export async function decideOpenRequestAudited(
  id: number,
  decision: "approve" | "deny",
  actor: AuditActor,
): Promise<DecideResult> {
  const decidedVia = `token:${actor.id}`;
  const before = await getOpenRequestById(id).catch(() => null);
  const result = await decideOpenRequest(id, decision, "api_token", decidedVia);
  if (result.status === 200 && before?.status === "pending") {
    const after = await getOpenRequestById(id).catch(() => null);
    if (after && (after.status === "approved" || after.status === "denied")) {
      try {
        await recordAdminAudit({
          actor,
          action: decision === "approve" ? "open_request.approve" : "open_request.deny",
          entityKind: "open_request",
          entityRef: String(id),
          details: {
            requestId: id,
            status: after.status,
            guestSlug: after.guestSlug,
            entityId: after.entityId,
          },
        });
      } catch (e) {
        console.error(
          `[audit] failed to record open_request.${decision} for ${id}:`,
          e instanceof Error ? e.message : String(e),
        );
      }
    }
  }
  return result;
}

/** Polling-GET response shape (guest surface), reused by cancel (Phase 4B).
 *  `status` is the derived guest-polling wire status (`executing` while an
 *  approved request's actuation is still in flight — see
 *  {@link openRequestPollingStatus}); every other surface keeps the raw
 *  stored status. */
function pollingShape(req: OpenRequest): Record<string, unknown> {
  return {
    id: req.id,
    status: openRequestPollingStatus(req),
    expiresAt: req.expiresAt,
    decidedAt: req.decidedAt,
    result: openRequestResultView(req),
  };
}

/**
 * Phase 4B: the guest cancels their OWN pending request (polling-token
 * authenticated at the route). Semantics mirror `decideOpenRequest`:
 * pending -> cancelled (200, audited once as `open_request.cancel` with a
 * `guest_polling` actor); already-cancelled -> 200 idempotent replay (no
 * second audit row); expired -> 409 `request_expired`; approved/denied ->
 * 409 `request_not_pending`. Nothing is ever executed or resurrected, and
 * approval tokens die with the request (decide paths require `pending`).
 */
export async function cancelOpenRequestForGuest(id: number, actor: AuditActor): Promise<DecideResult> {
  return withDecisionLock(`open-request:${id}`, async () => {
    let req = await getOpenRequestById(id);
    if (!req) {
      return { status: 404, body: { error: "Open request not found", code: "request_not_found" } };
    }
    if (req.status === "pending" && isOpenRequestExpired(req)) {
      await expireOpenRequest(req.id);
      req = (await getOpenRequestById(id)) ?? req;
    }
    if (req.status === "cancelled") {
      return { status: 200, body: pollingShape(req) };
    }
    if (req.status === "expired") {
      return { status: 409, body: { error: "Open request has expired", code: "request_expired", ...pollingShape(req) } };
    }
    if (req.status !== "pending") {
      return { status: 409, body: { error: "Open request already decided", code: "request_not_pending", ...pollingShape(req) } };
    }

    const cancelled = await cancelOpenRequestDb(req.id);
    const after = await getOpenRequestById(id);
    if (!cancelled || !after || after.status !== "cancelled") {
      // Lost a cross-process race: report the winner's terminal state.
      if (after?.status === "cancelled") return { status: 200, body: pollingShape(after) };
      return { status: 409, body: { error: "Open request already decided", code: "request_not_pending", ...pollingShape(after ?? req) } };
    }
    try {
      await recordAdminAudit({
        actor,
        action: "open_request.cancel",
        entityKind: "open_request",
        entityRef: String(id),
        details: { requestId: id, status: "cancelled", guestSlug: after.guestSlug, entityId: after.entityId },
      });
    } catch (e) {
      console.error(
        `[audit] failed to record open_request.cancel for ${id}:`,
        e instanceof Error ? e.message : String(e),
      );
    }
    return { status: 200, body: pollingShape(after) };
  });
}
