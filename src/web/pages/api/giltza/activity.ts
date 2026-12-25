import type { APIRoute } from "astro";
import { getActivityLogs, countActivityLogs, listGuests, getAllEntities, type ActivityFilters } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/**
 * B03 diagnosable activity endpoint.
 *
 * JSON (default, backwards compatible): a request WITHOUT the new params
 * returns exactly the previous shape — array, newest first, default limit
 * 100 (cap 100), same per-row fields (now plus `doorName`).
 *
 * Filters (all optional, combined with AND):
 *   guest=<slug>        exact guest_slug
 *   success=true|false  (also 1|0)
 *   entity=<entity_id>  exact entity_id
 *   from=<date|datetime>  inclusive lower bound on created_at
 *   to=<date|datetime>    inclusive upper bound on created_at
 *                         date-only = whole day; datetime = ISO, `T` allowed
 *   limit=<n>           JSON: default 100, max 100 (unchanged cap)
 *   offset=<n>          >= 0, default 0 (new; real DB pagination)
 *   lang=es|en          label language; default "es" (previous behaviour).
 *                       No other endpoint exposed a lang param, so this is
 *                       the declared one (no Accept-Language guessing).
 *   format=csv          export exactly the filtered rows as CSV download:
 *                       limit default 1000, max 5000; offset ignored.
 * Invalid success/from/to/format values -> 400 invalid_body.
 *
 * Total for numbered pagination: every 200 JSON and CSV response carries
 * `X-Total-Count: <n>` (see ACTIVITY_TOTAL_HEADER) — the SQL COUNT(*) of
 * ALL rows matching the filters (same WHERE as the page query), ignoring
 * limit/offset (and the CSV export cap). It is additive only: the JSON
 * body stays the bare array and a request without new params returns
 * exactly the previous body/shape/caps. In CSV, X-Total-Count is the
 * full filtered total, which may exceed the exported rows when the
 * export limit caps them.
 *
 * Label (localized): "<result> · <doorName> · <who>[ · <errorCode>][ · <deviceLabel>]"
 * where doorName = entities.name ?? entity_id (DB snapshot, never a live HA
 * call per request) and deviceLabel is the B01 persisted device label.
 */

export const ACTIVITY_DEFAULT_LIMIT = 100;
export const ACTIVITY_MAX_LIMIT = 100;
export const ACTIVITY_EXPORT_DEFAULT_LIMIT = 1000;
export const ACTIVITY_EXPORT_MAX_LIMIT = 5000;
/** Header carrying the filtered total row count (SQL COUNT) on 200 responses. */
export const ACTIVITY_TOTAL_HEADER = "X-Total-Count";

type Lang = "es" | "en";

const LABELS: Record<Lang, { ok: string; fail: string }> = {
  es: { ok: "Apertura correcta", fail: "Intento fallido" },
  en: { ok: "Successful opening", fail: "Failed attempt" },
};

function parseBound(raw: string | null, endOfDay: boolean): string | null | "invalid" {
  if (!raw) return null;
  const dateOnly = /^(\d{4}-\d{2}-\d{2})$/.exec(raw);
  if (dateOnly) {
    const d = new Date(`${raw}T12:00:00`);
    if (Number.isNaN(d.getTime())) return "invalid";
    return endOfDay ? `${raw} 23:59:59` : `${raw} 00:00:00`;
  }
  const dt = /^(\d{4}-\d{2}-\d{2})[T ](\d{2}):(\d{2})(?::(\d{2}))?$/.exec(raw);
  if (!dt) return "invalid";
  const normalized = `${dt[1]} ${dt[2]}:${dt[3]}:${dt[4] ?? "00"}`;
  const d = new Date(normalized.replace(" ", "T"));
  if (Number.isNaN(d.getTime())) return "invalid";
  return normalized;
}

function parseCount(raw: string | null, fallback: number, min: number, max: number): number {
  const n = Number(raw);
  if (raw === null || raw === "" || !Number.isFinite(n)) return fallback;
  return Math.min(max, Math.max(min, Math.floor(n)));
}

function csvCell(v: unknown): string {
  const s = v === null || v === undefined ? "" : String(v);
  return `"${s.replace(/"/g, '""')}"`;
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden" }, 403);
  }

  const url = new URL(request.url);
  const format = url.searchParams.get("format") ?? "json";
  if (format !== "json" && format !== "csv") {
    return json({ error: "Invalid format", code: "invalid_body" }, 400);
  }
  const lang: Lang = url.searchParams.get("lang") === "en" ? "en" : "es";

  const successRaw = url.searchParams.get("success");
  let success: boolean | null = null;
  if (successRaw !== null && successRaw !== "") {
    if (successRaw === "true" || successRaw === "1") success = true;
    else if (successRaw === "false" || successRaw === "0") success = false;
    else return json({ error: "Invalid success filter", code: "invalid_body" }, 400);
  }

  const from = parseBound(url.searchParams.get("from"), false);
  if (from === "invalid") return json({ error: "Invalid from date", code: "invalid_body" }, 400);
  const to = parseBound(url.searchParams.get("to"), true);
  if (to === "invalid") return json({ error: "Invalid to date", code: "invalid_body" }, 400);

  const filters: ActivityFilters = {
    guestSlug: url.searchParams.get("guest") || null,
    success,
    entityId: url.searchParams.get("entity") || null,
    from,
    to,
  };

  const isExport = format === "csv";
  const limit = isExport
    ? parseCount(url.searchParams.get("limit"), ACTIVITY_EXPORT_DEFAULT_LIMIT, 1, ACTIVITY_EXPORT_MAX_LIMIT)
    : parseCount(url.searchParams.get("limit"), ACTIVITY_DEFAULT_LIMIT, 1, ACTIVITY_MAX_LIMIT);
  const offset = isExport ? 0 : parseCount(url.searchParams.get("offset"), 0, 0, 1_000_000);

  const logs = await getActivityLogs(filters, limit, offset);
  const total = await countActivityLogs(filters);
  const guests = await listGuests();
  const names = new Map(guests.map((g) => [g.slug, g.name]));
  const doorNames = new Map((await getAllEntities()).map((e) => [e.entity_id, e.name]));

  const rows = logs.map((l) => {
    const guestName = l.guestSlug ? (names.get(l.guestSlug) ?? null) : null;
    const who = guestName ?? "—";
    const doorName = doorNames.get(l.entityId) ?? l.entityId;
    const words = LABELS[lang];
    let label = `${l.success ? words.ok : words.fail} · ${doorName} · ${who}`;
    if (l.errorCode) label += ` · ${l.errorCode}`;
    if (l.deviceLabel) label += ` · ${l.deviceLabel}`;
    return { ...l, guestName, errorCode: l.errorCode ?? null, deviceLabel: l.deviceLabel ?? null, doorName, label };
  });

  if (!isExport) {
    const res = json(rows);
    res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
    return res;
  }

  const header = ["id", "created_at", "guest_name", "guest_slug", "entity_id", "door_name", "success", "error_code", "device_label", "ip", "label"];
  const lines = [
    header.join(","),
    ...rows.map((r) =>
      [
        r.id,
        r.createdAt,
        r.guestName ?? "",
        r.guestSlug ?? "",
        r.entityId,
        r.doorName,
        r.success ? 1 : 0,
        r.errorCode ?? "",
        r.deviceLabel ?? "",
        r.ip ?? "",
        r.label,
      ]
        .map(csvCell)
        .join(","),
    ),
  ];
  return new Response(lines.join("\n") + "\n", {
    status: 200,
    headers: {
      "Content-Type": "text/csv; charset=utf-8",
      "Content-Disposition": 'attachment; filename="giltza-activity.csv"',
      [ACTIVITY_TOTAL_HEADER]: String(total),
    },
  });
};
