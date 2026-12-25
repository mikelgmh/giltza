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
