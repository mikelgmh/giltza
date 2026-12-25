// B03 activity endpoint query building + free-text search resolution.
// Pure helpers (no Vue/fetch) so the contract mapping is unit-testable.

export interface ActivityQueryParams {
  guestSlug?: string | null;
  entityId?: string | null;
  success?: boolean | null;
  /** YYYY-MM-DD (date-only = whole day server-side) or datetime. */
  from?: string | null;
  to?: string | null;
  lang: string;
  limit?: number | null;
  offset?: number | null;
  format?: "csv" | null;
}

/**
 * Build the query string for GET /api/giltza/activity. Only present,
 * non-empty params are sent, except `lang`, which is always sent: the
 * server defaults label language to "es", so the console must declare
 * the current UI language explicitly. `success=false` is a real filter
 * and must be kept (only null/undefined mean "all").
 */
export function buildActivityQuery(p: ActivityQueryParams): string {
  const qs = new URLSearchParams();
  if (p.guestSlug) qs.set("guest", p.guestSlug);
  if (p.entityId) qs.set("entity", p.entityId);
  if (p.success === true) qs.set("success", "true");
  else if (p.success === false) qs.set("success", "false");
  if (p.from) qs.set("from", p.from);
  if (p.to) qs.set("to", p.to);
  qs.set("lang", p.lang === "en" ? "en" : "es");
  if (p.limit !== null && p.limit !== undefined) qs.set("limit", String(p.limit));
  if (p.offset !== null && p.offset !== undefined) qs.set("offset", String(p.offset));
  if (p.format === "csv") qs.set("format", "csv");
  return qs.toString();
}

/**
 * Numbered-pagination math for the Activity screen (pure, no Vue/fetch).
 *
 * The filtered total is owned by the backend endpoint (parallel work; its
 * exact field/header contract is NOT wired yet — see `extractActivityTotal`
 * call site in AccessConsole `fetchActivityPage`, the single cableado point).
 * Until the total arrives, `total: null` is a first-class input: pageCount
 * stays null and hasNext is inferred from the last fetched page being full
 * (the degraded pre-total behaviour), never fabricated.
 */
export interface ActivityPaginationInput {
  /** Filtered row count from the endpoint, or null when it did not send one. */
  total?: number | null;
  /** Page size (100 = the endpoint JSON cap when no selector is offered). */
  limit: number;
  /** Requested 1-based page; clamped when total is known. */
  page?: number | null;
  /** Offset alternative to page (page wins when both are given). */
  offset?: number | null;
  /** Rows returned by the last fetch; only used for hasNext when total is null. */
  lastPageRowCount?: number | null;
}

export interface ActivityPagination {
  total: number | null;
  limit: number;
  /** 1-based, clamped into [1, pageCount] when total is known and > 0. */
  page: number;
  /** null when total is unknown; 0 when total is 0. */
  pageCount: number | null;
  /** (page - 1) * limit for the clamped page. */
  offset: number;
  hasPrev: boolean;
  hasNext: boolean;
}

function saneLimit(limit: number): number {
  return Number.isFinite(limit) && limit > 0 ? Math.floor(limit) : 100;
}

function saneTotal(total: number | null | undefined): number | null {
  if (total === null || total === undefined) return null;
  const n = Number(total);
  return Number.isFinite(n) && n >= 0 ? Math.floor(n) : null;
}

/** Offset for a 1-based page at a given size (page < 1 clamps to the first page). */
export function activityOffsetForPage(page: number, limit: number): number {
  const p = Number.isFinite(page) ? Math.floor(page) : 1;
  return (Math.max(1, p) - 1) * saneLimit(limit);
}

/** Clamp a 1-based page into [1, pageCount]; total 0/unknown keeps page 1. */
export function clampActivityPage(page: number, total: number | null | undefined, limit: number): number {
  const t = saneTotal(total);
  const p = Number.isFinite(page) ? Math.floor(page) : 1;
  if (t === null || t === 0) return 1;
  const pageCount = Math.ceil(t / saneLimit(limit));
  return Math.min(Math.max(1, p), pageCount);
}

export function computeActivityPagination(input: ActivityPaginationInput): ActivityPagination {
  const limit = saneLimit(input.limit);
  const total = saneTotal(input.total);
  const requested =
    input.page !== null && input.page !== undefined
      ? Math.floor(Number(input.page))
      : input.offset !== null && input.offset !== undefined && Number.isFinite(Number(input.offset))
        ? Math.floor(Number(input.offset) / limit) + 1
        : 1;
  if (total === null) {
    const page = Number.isFinite(requested) ? Math.max(1, requested) : 1;
    const rows = input.lastPageRowCount;
    return {
      total: null,
      limit,
      page,
      pageCount: null,
      offset: (page - 1) * limit,
      hasPrev: page > 1,
      // Degraded fallback: a full page may have a successor; a short page is last.
      hasNext: rows !== null && rows !== undefined && Number.isFinite(Number(rows)) ? Number(rows) >= limit : false,
    };
  }
  if (total === 0) {
    return { total: 0, limit, page: 1, pageCount: 0, offset: 0, hasPrev: false, hasNext: false };
  }
  const pageCount = Math.ceil(total / limit);
  const page = Math.min(Math.max(1, Number.isFinite(requested) ? requested : 1), pageCount);
  return {
    total,
    limit,
    page,
    pageCount,
    offset: (page - 1) * limit,
    hasPrev: page > 1,
    hasNext: page < pageCount,
  };
}

/**
 * Defensive total extraction. Accepts every retrocompatible shape the backend
 * could plausibly ship, in this precedence:
 *   1. headerTotal (e.g. `X-Total-Count` response header, when readable)
 *   2. object payload fields `total`, `totalCount`, `count`, `totalRecords`
 * A bare array payload (today's contract) yields null — the caller keeps the
 * degraded no-total pagination instead of inventing a count.
 * CABLEADO PENDIENTE: when Backend documents the exact field/header, set
 * `headerTotal` (or prune to that single field) at the one call site in
 * AccessConsole.fetchActivityPage; no other code needs to change.
 */
export function extractActivityTotal(payload: unknown, headerTotal?: string | number | null): number | null {
  const fromHeader = saneTotal(headerTotal ?? null);
  if (fromHeader !== null) return fromHeader;
  if (payload === null || typeof payload !== "object" || Array.isArray(payload)) return null;
  const rec = payload as Record<string, unknown>;
  for (const key of ["total", "totalCount", "count", "totalRecords"] as const) {
    const v = saneTotal(rec[key] as number | null | undefined);
    if (v !== null) return v;
  }
  return null;
}

/** Rows from either today's bare-array payload or an object-wrapped payload. */
export function extractActivityRows<T>(payload: unknown): T[] {
  if (Array.isArray(payload)) return payload as T[];
  if (payload !== null && typeof payload === "object") {
    const rec = payload as Record<string, unknown>;
    for (const key of ["rows", "items", "data", "activity"] as const) {
      if (Array.isArray(rec[key])) return rec[key] as T[];
    }
  }
  return [];
}

export interface ActivitySearchGuest {
  name: string;
  slug: string;
}
export interface ActivitySearchDevice {
  name: string;
  entity_id: string;
}

export type ActivitySearchResolution =
  | { status: "empty"; guestSlug: null; entityId: null }
  | { status: "guest"; guestSlug: string; entityId: null }
  | { status: "entity"; guestSlug: null; entityId: string }
  | { status: "unmatched"; guestSlug: null; entityId: null };

/**
 * Resolve the free-text activity search against the already-loaded
 * guests/devices lists, to exact server filters (guest slug / entity_id).
 * Deterministic precedence (documented UX criterion):
 *   1. exact entity_id (case-insensitive)
 *   2. exact guest name (unique), then unique guest-name substring
 *   3. exact device name (unique), then unique device name/entity substring
 *   4. otherwise "unmatched": the UI must say so explicitly instead of
 *      sending an invented/empty server filter.
 * Person substring beats door substring when both are uniquely matched.
 */
export function resolveActivitySearch(
  text: string,
  guests: ActivitySearchGuest[],
  devices: ActivitySearchDevice[],
): ActivitySearchResolution {
  const q = text.trim().toLowerCase();
  if (!q) return { status: "empty", guestSlug: null, entityId: null };

  const exactEntity = devices.find((d) => d.entity_id.toLowerCase() === q);
  if (exactEntity) return { status: "entity", guestSlug: null, entityId: exactEntity.entity_id };

  const exactGuests = guests.filter((g) => g.name.trim().toLowerCase() === q);
  if (exactGuests.length === 1) return { status: "guest", guestSlug: exactGuests[0]!.slug, entityId: null };
  const subGuests = guests.filter((g) => g.name.toLowerCase().includes(q));
  if (subGuests.length === 1) return { status: "guest", guestSlug: subGuests[0]!.slug, entityId: null };

  const exactDevices = devices.filter((d) => d.name.trim().toLowerCase() === q);
  if (exactDevices.length === 1) return { status: "entity", guestSlug: null, entityId: exactDevices[0]!.entity_id };
  const subDevices = devices.filter(
    (d) => d.name.toLowerCase().includes(q) || d.entity_id.toLowerCase().includes(q),
  );
  if (subDevices.length === 1) return { status: "entity", guestSlug: null, entityId: subDevices[0]!.entity_id };

  return { status: "unmatched", guestSlug: null, entityId: null };
}
