import { eq } from "drizzle-orm";
import { createHash } from "node:crypto";
import { getDb, openIdempotencyTable } from "./connection";

/**
 * T18: persisted Idempotency-Key records for POST /api/giltza/open.
 *
 * One row per client-generated key: the payload fingerprint plus the exact
 * stored response (HTTP status + JSON body text). A retry of the same tap
 * attempt replays that response without re-actuating Home Assistant; the
 * same key with a different payload is a conflict (409 in the endpoint).
 *
 * TTL is short (5 minutes — comfortably above the guest client's 50 s open
 * timeout and its single automatic retry) and enforced lazily on lookup:
 * expired rows read as absent and are deleted on sight, so no sweeper is
 * needed. `expiresAt` is epoch milliseconds in both dialects.
 */
export const OPEN_IDEMPOTENCY_TTL_MS = 5 * 60_000;

/** Header value cap: a UUID is 36 chars; 128 leaves room for API clients. */
export const OPEN_IDEMPOTENCY_KEY_MAX_LENGTH = 128;

export interface OpenIdempotencyRecord {
  key: string;
  fingerprint: string;
  guestSlug: string;
  entityId: string;
  status: number;
  body: string;
  expiresAtMs: number;
  createdAt: string | null;
}

export interface PutOpenIdempotencyRecordParams {
  key: string;
  fingerprint: string;
  guestSlug: string;
  entityId: string;
  status: number;
  body: string;
  /** Epoch-ms override (defaults to now + TTL); tests use it for expiry. */
  expiresAtMs?: number;
}

/** Trimmed header value within bounds, or null when unusable as a key. */
export function normalizeIdempotencyKey(raw: unknown): string | null {
  if (typeof raw !== "string") return null;
  const key = raw.trim();
  if (!key || key.length > OPEN_IDEMPOTENCY_KEY_MAX_LENGTH) return null;
  return key;
}

export interface OpenPayloadFingerprintInput {
  slug: string;
  entityId: string;
  /** SHA-256 hex of the device key (never the raw key), or "" when absent. */
  deviceKeyHash: string;
  lat?: number | null;
  lng?: number | null;
  accuracy?: number | null;
  /** WebAuthn credential id when a passkey assertion rides along, else null. */
  webauthnId?: string | null;
}

/**
 * Stable fingerprint of everything that defines "the same attempt".
 * The WebAuthn assertion bytes themselves are deliberately excluded: they
 * are single-use by design (fresh signature + counter per ceremony), so a
 * legitimate automatic retry carries a NEW assertion — fingerprinting it
 * would false-conflict. The credential id IS included (same key presented
 * by a different credential is a different attempt). Coordinates are part
 * of the payload, so reusing a key from another place conflicts.
 */
export function openPayloadFingerprint(input: OpenPayloadFingerprintInput): string {
  const canonical = JSON.stringify({
    slug: input.slug,
    entityId: input.entityId,
    deviceKeyHash: input.deviceKeyHash ?? "",
    lat: input.lat ?? null,
    lng: input.lng ?? null,
    accuracy: input.accuracy ?? null,
    webauthnId: input.webauthnId ?? null,
  });
  return createHash("sha256").update(canonical).digest("hex");
}

function rowToRecord(row: any): OpenIdempotencyRecord {
  return {
    key: row.idempotencyKey ?? row.idempotency_key,
    fingerprint: row.fingerprint,
    guestSlug: row.guestSlug ?? row.guest_slug,
    entityId: row.entityId ?? row.entity_id,
    status: Number(row.status),
    body: String(row.body ?? ""),
    expiresAtMs: Number(row.expiresAt ?? row.expires_at ?? 0),
    createdAt: row.createdAt ?? row.created_at ?? null,
  };
}

/**
 * Fetch a live record by key. Expired rows are deleted and read as absent.
 * Never throws for a missing key; DB errors propagate to the caller.
 */
export async function getOpenIdempotencyRecord(
  key: string,
  nowMs: number = Date.now(),
): Promise<OpenIdempotencyRecord | null> {
  const db = await getDb();
  const rows = await db
    .select()
    .from(openIdempotencyTable)
    .where(eq(openIdempotencyTable.idempotencyKey, key))
    .limit(1);
  if (!rows.length) return null;
  const record = rowToRecord(rows[0]);
  if (record.expiresAtMs <= nowMs) {
    await deleteOpenIdempotencyRecord(key);
    return null;
  }
  return record;
}

/**
 * Store the result of a keyed open attempt. Throws on a primary-key race
 * (another process stored first); the caller re-reads and replays/conflicts.
 */
export async function putOpenIdempotencyRecord(
  params: PutOpenIdempotencyRecordParams,
): Promise<OpenIdempotencyRecord> {
  const db = await getDb();
  const expiresAtMs = params.expiresAtMs ?? Date.now() + OPEN_IDEMPOTENCY_TTL_MS;
  await db.insert(openIdempotencyTable).values({
    idempotencyKey: params.key,
    fingerprint: params.fingerprint,
    guestSlug: params.guestSlug,
    entityId: params.entityId,
    status: params.status,
    body: params.body,
    expiresAt: expiresAtMs,
  });
  // Return the record as inserted (no re-read: getOpenIdempotencyRecord
  // would lazily delete an already-expired row, e.g. test-seeded ones).
  return {
    key: params.key,
    fingerprint: params.fingerprint,
    guestSlug: params.guestSlug,
    entityId: params.entityId,
    status: params.status,
    body: params.body,
    expiresAtMs,
    createdAt: null,
  };
}

export async function deleteOpenIdempotencyRecord(key: string): Promise<void> {
  const db = await getDb();
  await db
    .delete(openIdempotencyTable)
    .where(eq(openIdempotencyTable.idempotencyKey, key));
}
