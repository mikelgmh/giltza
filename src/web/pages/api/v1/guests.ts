import type { APIRoute } from "astro";
import { authenticateApiToken } from "@/shared/api-auth";
import { ACTIVITY_TOTAL_HEADER } from "@/shared/activity-api";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, createGuestFromBody, listGuestsPage, listGuestsWithMeta, parseListParams } from "@/shared/guest-api";

/**
 * Programmatic guest API (Bearer token, scope `read` / `write`).
 * Identical payloads and error codes to the admin console endpoints —
 * the shared cores in `@/shared/guest-api` back both surfaces.
 *
 * T16: read-scope tokens receive the read projection (`GuestView` "read":
 * no guest slug, no exact geofence coordinates); write tokens keep the
 * full payload. The console surface is untouched either way.
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiToken(request, "read", clientAddress);
  if (!auth.ok) return auth.response;

  // Phase 4A: no paging/filter params -> legacy full array, unchanged.
  // Any param present -> filtered/paged array + X-Total-Count total.
  const parsed = parseListParams(new URL(request.url).searchParams, { allowActiveValid: true });
  if (!parsed.ok) {
    return json({ error: parsed.error, code: parsed.code }, 400);
  }
  const view = auth.scope === "write" ? "full" : "read";
  if (!parsed.present) {
    return json(await listGuestsWithMeta(view));
  }
  const { rows, total } = await listGuestsPage(parsed.query, view);
  const res = json(rows);
  res.headers.set(ACTIVITY_TOTAL_HEADER, String(total));
  return res;
};

export const POST: APIRoute = async ({ request, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createGuestFromBody(body, { requestOrigin: new URL(request.url).origin, actor });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
