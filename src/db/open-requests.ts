import { and, asc, desc, eq, ne, sql } from "drizzle-orm";
import { createHash, randomBytes, timingSafeEqual } from "node:crypto";
import { getDb, openRequestsTable, openRequestApprovalTokensTable, nowSql } from "./connection";
import { parseStoredApprovalNotifyServices, encodeApprovalNotifyServices } from "@/shared/ha-client";

/**
 * Pending guest opening requests (approval mode). A guest with
 * `requireApproval` on creates one of these instead of actuating HA; an
 * admin approves (which runs the stored request through the normal open
 * execution exactly once) or denies it, within {@link OPEN_REQUEST_TTL_MS}.
 * Only the SHA-256 hash of the per-request polling token is stored — the
 * plaintext token is returned once at creation to the creating browser.
 *
 * Timestamps are DB text in UTC wall format ("YYYY-MM-DD HH:MM:SS"), the
 * same format the boot-DDL `datetime('now')` / `TO_CHAR(NOW() AT TIME ZONE 'UTC', …)` defaults
 * produce, so `createdAt`/`decidedAt` can rely on `nowSql` while
 * `expiresAt` is computed explicitly in JS (UTC, see formatDbUtc below).
 */

export const OPEN_REQUEST_TTL_MS = 5 * 60_000;

export type OpenRequestStatus = "pending" | "approved" | "denied" | "expired" | "cancelled";
/** Phase 3: `api_token` decisions come only from the dedicated `approve`
 *  scope (never from a generic write token); `decidedVia` holds `token:<id>`. */
export type OpenRequestDecidedBy = "console" | "approval_link" | "api_token";

export interface OpenRequest {
  id: number;
  guestSlug: string;
  entityId: string;
  /** Internal only (hash of the polling token); never exposed publicly. */
  pollTokenHash: string;
  deviceLabel: string | null;
  ip: string | null;
  /** Raw User-Agent header of the requesting browser; null on legacy rows
   *  and when the client sent none. Parsed only at admin serialization. */
  userAgent: string | null;
  geoLat: number | null;
  geoLng: number | null;
  geoAccuracy: number | null;
  status: OpenRequestStatus;
  /** Raw stored snapshot: plain single target or JSON array string, or null. */
  notifyService: string | null;
  /** Every target notified for this request (parsed from `notifyService`). */
  notifyServices: string[];
  decidedBy: OpenRequestDecidedBy | null;
  /** Notify target whose approval token decided (approval_link only). */
  decidedVia: string | null;
  openVerified: boolean | null;
  openVerification: string | null;
  openErrorCode: string | null;
  createdAt: string;
  expiresAt: string;
  decidedAt: string | null;
}

export interface CreateOpenRequestParams {
  guestSlug: string;
  entityId: string;
  pollTokenHash: string;
  deviceLabel?: string | null;
  ip?: string | null;
  userAgent?: string | null;
  geoLat?: number | null;
  geoLng?: number | null;
  geoAccuracy?: number | null;
  notifyService?: string | null;
  /** All targets to snapshot (encodes over `notifyService` when present). */
  notifyServices?: string[] | null;
  now?: Date;
}

const p2 = (n: number) => String(n).padStart(2, "0");

/** Format a Date as a DB UTC-wall timestamp ("YYYY-MM-DD HH:MM:SS"). */
export function formatDbUtc(d: Date): string {
  return `${d.getUTCFullYear()}-${p2(d.getUTCMonth() + 1)}-${p2(d.getUTCDate())} ${p2(d.getUTCHours())}:${p2(d.getUTCMinutes())}:${p2(d.getUTCSeconds())}`;
}

/** Parse a DB UTC-wall timestamp (or ISO string); null when unparseable. */
export function parseDbUtc(value: string | null | undefined): Date | null {
  if (!value) return null;
  const iso = value.includes("T") ? value : value.replace(" ", "T");
  const d = new Date(/[zZ]$|[+-]\d{2}:?\d{2}$/.test(iso) ? iso : `${iso}Z`);
  return Number.isNaN(d.getTime()) ? null : d;
}

export function hashPollToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

/** Unguessable per-request polling token (plaintext returned once). */
export function generatePollToken(): string {
  return randomBytes(32).toString("base64url");
}

export function verifyPollToken(token: string, storedHash: string): boolean {
  if (!token || !storedHash) return false;
  const a = Buffer.from(hashPollToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

/**
 * Per-(request, target) approval tokens: a distinct random 32-byte
 * credential per notification device, each authorizing exactly one
 * approve/deny decision for that one request via that device. Only
 * SHA-256 hashes are stored (table `open_request_approval_tokens`,
 * PK request_id + notify_service); plaintexts are embedded exclusively
 * in the respective device's notification URI actions (never returned
 * to the guest, logged, or exposed by any API response). Token expiry
 * is DERIVED from the parent request: each token dies at the request's
 * `expiresAt` (created + 5 minutes) — there is no independent TTL.
 */
export function generateApprovalToken(): string {
  return randomBytes(32).toString("base64url");
}

export function hashApprovalToken(token: string): string {
  return createHash("sha256").update(token).digest("hex");
}

export function verifyApprovalToken(token: string, storedHash: string | null | undefined): boolean {
  if (!token || !storedHash) return false;
  const a = Buffer.from(hashApprovalToken(token), "hex");
  const b = Buffer.from(storedHash, "hex");
  return a.length === b.length && timingSafeEqual(a, b);
}

export interface ApprovalTokenRecord {
  requestId: number;
  notifyService: string;
  tokenHash: string;
}

/** Store one device's approval-token hash bound to (request, target). */
export async function createApprovalToken(requestId: number, notifyService: string, tokenHash: string): Promise<void> {
  const db = await getDb();
  await db.insert(openRequestApprovalTokensTable).values({ requestId, notifyService, tokenHash });
}

/** All approval-token rows for a request (one per notified device). */
export async function listApprovalTokens(requestId: number): Promise<ApprovalTokenRecord[]> {
  if (!Number.isInteger(requestId) || requestId <= 0) return [];
  const db = await getDb();
  const rows = await db
    .select()
    .from(openRequestApprovalTokensTable)
    .where(eq(openRequestApprovalTokensTable.requestId, requestId));
  return rows.map((r: any) => ({
    requestId: Number(r.requestId ?? r.request_id),
    notifyService: String(r.notifyService ?? r.notify_service ?? ""),
    tokenHash: String(r.tokenHash ?? r.token_hash ?? ""),
  }));
}

function toNumOrNull(v: unknown): number | null {
  if (v === null || v === undefined) return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
}

function rowToOpenRequest(row: any): OpenRequest {
  const statusRaw = String(row.status ?? "pending");
  const status: OpenRequestStatus =
    statusRaw === "approved" || statusRaw === "denied" || statusRaw === "expired" || statusRaw === "cancelled" ? statusRaw : "pending";
  const decidedByRaw = row.decidedBy ?? row.decided_by ?? null;
  return {
    id: Number(row.id),
    guestSlug: row.guestSlug ?? row.guest_slug,
    entityId: row.entityId ?? row.entity_id,
    pollTokenHash: row.pollTokenHash ?? row.poll_token_hash ?? "",
    deviceLabel: row.deviceLabel ?? row.device_label ?? null,
    ip: row.ip ?? null,
    userAgent: row.userAgent ?? row.user_agent ?? null,
    geoLat: toNumOrNull(row.geoLat ?? row.geo_lat),
    geoLng: toNumOrNull(row.geoLng ?? row.geo_lng),
    geoAccuracy: toNumOrNull(row.geoAccuracy ?? row.geo_accuracy),
    status,
    notifyService: row.notifyService ?? row.notify_service ?? null,
    notifyServices: parseStoredApprovalNotifyServices(row.notifyService ?? row.notify_service ?? null),
    decidedBy: decidedByRaw === "console" || decidedByRaw === "approval_link" || decidedByRaw === "api_token" ? decidedByRaw : null,
    decidedVia: row.decidedVia ?? row.decided_via ?? null,
    openVerified: (() => { const v = row.openVerified ?? row.open_verified ?? null; return v === null ? null : Boolean(v); })(),
    openVerification: row.openVerification ?? row.open_verification ?? null,
    openErrorCode: row.openErrorCode ?? row.open_error_code ?? null,
    createdAt: row.createdAt ?? row.created_at,
    expiresAt: row.expiresAt ?? row.expires_at,
    decidedAt: row.decidedAt ?? row.decided_at ?? null,
  };
}

export function isOpenRequestExpired(req: Pick<OpenRequest, "expiresAt">, now: Date = new Date()): boolean {
  const exp = parseDbUtc(req.expiresAt);
  return exp !== null && now.getTime() >= exp.getTime();
}

export async function createOpenRequest(params: CreateOpenRequestParams): Promise<OpenRequest> {
  const db = await getDb();
  const now = params.now ?? new Date();
  const expiresAt = formatDbUtc(new Date(now.getTime() + OPEN_REQUEST_TTL_MS));
  const inserted = await db
    .insert(openRequestsTable)
    .values({
      guestSlug: params.guestSlug,
      entityId: params.entityId,
      pollTokenHash: params.pollTokenHash,
      deviceLabel: params.deviceLabel ?? null,
      ip: params.ip ?? null,
      userAgent: params.userAgent ?? null,
      geoLat: params.geoLat ?? null,
      geoLng: params.geoLng ?? null,
      geoAccuracy: params.geoAccuracy ?? null,
      status: "pending",
      notifyService:
        params.notifyServices !== undefined && params.notifyServices !== null
          ? encodeApprovalNotifyServices(params.notifyServices)
          : (params.notifyService ?? null),
      expiresAt,
    })
    .returning();
  const row = inserted[0] ?? (await db.select().from(openRequestsTable).where(eq(openRequestsTable.id, (inserted as any).id)).limit(1))[0];
  return rowToOpenRequest(row);
}

export async function getOpenRequestById(id: number): Promise<OpenRequest | null> {
  if (!Number.isInteger(id) || id <= 0) return null;
  const db = await getDb();
  const rows = await db.select().from(openRequestsTable).where(eq(openRequestsTable.id, id)).limit(1);
  return rows.length ? rowToOpenRequest(rows[0]) : null;
}

/**
 * The live pending request for a guest+entity, if any (still within its
 * TTL). Lazily expires stale pending rows it finds so dedupe never returns
 * a dead request.
 */
export async function getPendingOpenRequest(
  guestSlug: string,
  entityId: string,
  now: Date = new Date(),
): Promise<OpenRequest | null> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(openRequestsTable)
    .where(
      and(
        eq(openRequestsTable.guestSlug, guestSlug),
        eq(openRequestsTable.entityId, entityId),
        eq(openRequestsTable.status, "pending"),
      ),
    )
    .orderBy(desc(openRequestsTable.id))
    .limit(5);
  for (const r of rows) {
    const req = rowToOpenRequest(r);
    if (isOpenRequestExpired(req, now)) {
      await expireOpenRequest(req.id, now);
      continue;
    }
    return req;
  }
  return null;
}

/** Mark a pending request expired (conditional: only from `pending`). */
export async function expireOpenRequest(id: number, now: Date = new Date()): Promise<boolean> {
  const db = await getDb();
  const updated = await db
    .update(openRequestsTable)
    .set({ status: "expired", decidedAt: nowSql })
    .where(and(eq(openRequestsTable.id, id), eq(openRequestsTable.status, "pending")))
    .returning({ id: openRequestsTable.id });
  void now;
  return updated.length > 0;
}

/** Expire every stale pending request. Returns how many were expired. */
export async function expireStaleOpenRequests(now: Date = new Date()): Promise<number> {
  const db = await getDb();
  const rows = await db.select().from(openRequestsTable).where(eq(openRequestsTable.status, "pending"));
  let count = 0;
  for (const r of rows) {
    const req = rowToOpenRequest(r);
    if (isOpenRequestExpired(req, now)) {
      if (await expireOpenRequest(req.id, now)) count++;
    }
  }
  return count;
}

/** Pending requests for the console fallback list (stale ones expired first). */
export async function listPendingOpenRequests(now: Date = new Date()): Promise<OpenRequest[]> {
  await expireStaleOpenRequests(now);
  const db = await getDb();
  const rows = await db
    .select()
    .from(openRequestsTable)
    .where(eq(openRequestsTable.status, "pending"))
    .orderBy(asc(openRequestsTable.id));
  return rows.map(rowToOpenRequest);
}

export type OpenRequestListStatus = OpenRequestStatus | "all";

/**
 * Phase 1C: paginated listing by status behind GET /api/v1/open-requests and
 * the MCP `list_open_requests` tool. `pending` lazily expires stale rows
 * first (like the console list) and keeps the console's oldest-first order
 * (the queue an admin works through); decided/all read newest first.
 * Limit/offset are clamped by the caller-facing service, and re-clamped
 * here as a backstop.
 */
export async function listOpenRequestsByStatus(
  status: OpenRequestListStatus,
  limit: number,
  offset: number = 0,
): Promise<OpenRequest[]> {
  if (status === "pending") await expireStaleOpenRequests();
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 50));
  const safeOffset = Math.max(0, Math.floor(offset) || 0);
  let q = db.select().from(openRequestsTable);
  if (status !== "all") q = q.where(eq(openRequestsTable.status, status));
  const rows =
    status === "pending"
      ? await q.orderBy(asc(openRequestsTable.id)).limit(safeLimit).offset(safeOffset)
      : await q.orderBy(desc(openRequestsTable.id)).limit(safeLimit).offset(safeOffset);
  return rows.map(rowToOpenRequest);
}

/** Total rows for `listOpenRequestsByStatus` (same lazy expiry for pending). */
export async function countOpenRequestsByStatus(status: OpenRequestListStatus): Promise<number> {
  if (status === "pending") await expireStaleOpenRequests();
  const db = await getDb();
  let q = db.select({ total: sql<number>`count(*)` }).from(openRequestsTable);
  if (status !== "all") q = q.where(eq(openRequestsTable.status, status));
  const rows = await q;
  return Number(rows[0]?.total ?? 0);
}

/** Recent decided requests (approved/denied/expired) for the console
 *  solicitudes history, newest first. Bounded: the console only shows the
 *  latest resolved ones, never the full audit trail (that lives in the
 *  activity/access log). */
export async function listRecentDecidedOpenRequests(limit = 20): Promise<OpenRequest[]> {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(100, Math.floor(limit) || 20));
  const rows = await db
    .select()
    .from(openRequestsTable)
    .where(ne(openRequestsTable.status, "pending"))
    .orderBy(desc(openRequestsTable.id))
    .limit(safeLimit);
  return rows.map(rowToOpenRequest);
}

/** Decided statuses the console resolved list can filter by (never pending). */
export type OpenRequestDecidedStatus = Exclude<OpenRequestStatus, "pending">;

export interface DecidedOpenRequestsQuery {
  /** Exact decided status, or null/undefined for every decided request. */
  status?: OpenRequestDecidedStatus | null;
  limit?: number;
  offset?: number;
}

/** Shared WHERE for the resolved page query and its total count, so a page
 *  and `X-Total-Count` always describe the same filtered set. Without a
 *  status the set is every decided request (approved/denied/expired). */
function buildDecidedWhere(status: OpenRequestDecidedStatus | null | undefined) {
  return status ? eq(openRequestsTable.status, status) : ne(openRequestsTable.status, "pending");
}

/**
 * One page of decided requests for the console resolved table, most
 * recently resolved first (`decidedAt` desc; DB timestamps are UTC-wall
 * text so lexical order is chronological; legacy rows without a decision
 * timestamp fall back to `createdAt` via COALESCE) with `id` desc as the
 * stable tiebreak, so offset pages are disjoint and gap-free. Limit is
 * capped at 100, offset at 1e6 (same bounds as /activity).
 */
export async function listDecidedOpenRequests(query: DecidedOpenRequestsQuery = {}): Promise<OpenRequest[]> {
  const db = await getDb();
  const safeLimit = Math.max(1, Math.min(100, Math.floor(query.limit ?? 10) || 10));
  const safeOffset = Math.max(0, Math.min(1_000_000, Math.floor(query.offset ?? 0) || 0));
  const rows = await db
    .select()
    .from(openRequestsTable)
    .where(buildDecidedWhere(query.status))
    .orderBy(
      desc(sql`coalesce(${openRequestsTable.decidedAt}, ${openRequestsTable.createdAt})`),
      desc(openRequestsTable.id),
    )
    .limit(safeLimit)
    .offset(safeOffset);
  return rows.map(rowToOpenRequest);
}

/** Filtered decided total (SQL COUNT over the same WHERE as
 *  {@link listDecidedOpenRequests}, ignoring limit/offset). */
export async function countDecidedOpenRequests(query: { status?: OpenRequestDecidedStatus | null } = {}): Promise<number> {
  const db = await getDb();
  const rows = await db
    .select({ total: sql<number>`count(*)` })
    .from(openRequestsTable)
    .where(buildDecidedWhere(query.status));
  return Number(rows[0]?.total ?? 0);
}

/**
 * Conditional pending -> approved claim (exactly-once gate for approval):
 * only the caller that flips the row executes the stored opening; a second
 * approver finds no pending row and reads the stored result instead.
 * Returns true when this caller won the claim.
 */
export async function claimOpenRequestApproval(id: number, decidedBy: OpenRequestDecidedBy, decidedVia?: string | null): Promise<boolean> {
  const db = await getDb();
  const updated = await db
    .update(openRequestsTable)
    .set({ status: "approved", decidedBy, decidedVia: decidedVia ?? null, decidedAt: nowSql })
    .where(and(eq(openRequestsTable.id, id), eq(openRequestsTable.status, "pending")))
    .returning({ id: openRequestsTable.id });
  return updated.length > 0;
}

/**
 * Phase 4B: conditional pending -> cancelled (guest withdrawing their own
 * request via the polling token). `decidedBy`/`decidedVia` stay null (the
 * guest is not an approver); `decidedAt` stamps the terminal transition.
 * Returns true when this caller won the transition.
 */
export async function cancelOpenRequest(id: number): Promise<boolean> {
  const db = await getDb();
  const updated = await db
    .update(openRequestsTable)
    .set({ status: "cancelled", decidedAt: nowSql })
    .where(and(eq(openRequestsTable.id, id), eq(openRequestsTable.status, "pending")))
    .returning({ id: openRequestsTable.id });
  return updated.length > 0;
}

/** Conditional pending -> denied. Returns true when this caller won it. */
export async function denyOpenRequest(id: number, decidedBy: OpenRequestDecidedBy, decidedVia?: string | null): Promise<boolean> {
  const db = await getDb();
  const updated = await db
    .update(openRequestsTable)
    .set({ status: "denied", decidedBy, decidedVia: decidedVia ?? null, decidedAt: nowSql })
    .where(and(eq(openRequestsTable.id, id), eq(openRequestsTable.status, "pending")))
    .returning({ id: openRequestsTable.id });
  return updated.length > 0;
}

/** Persist the open result fields after an approved request executed. */
export async function storeOpenRequestResult(
  id: number,
  result: { verified: boolean | null; verification: string | null; errorCode: string | null },
): Promise<void> {
  const db = await getDb();
  await db
    .update(openRequestsTable)
    .set({
      openVerified: result.verified === null ? null : result.verified ? 1 : 0,
      openVerification: result.verification,
      openErrorCode: result.errorCode,
    })
    .where(eq(openRequestsTable.id, id));
}
