import type { APIRoute } from "astro";
import { getGuestBySlug } from "@/db";
import { authenticateApiToken } from "@/shared/api-auth";
import { getClientIp, json } from "@/shared/giltza";
import { apiTokenActor, deleteGuestCore, guestWithMeta, patchGuestActive, updateGuestFromBody } from "@/shared/guest-api";

/**
 * Single guest read (scope `read`) / active toggle + full update + delete
 * (scope `write`). T16: read-scope tokens get the read projection (no slug /
 * exact geo); write tokens keep the full payload.
 */
export const GET: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "read", clientAddress);
  if (!auth.ok) return auth.response;

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const guest = await guestWithMeta(await getGuestBySlug(slug), auth.scope === "write" ? "full" : "read");
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  return json(guest);
};

export const PATCH: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await patchGuestActive(slug, body, actor);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};

/**
 * Full guest update (scope `write`): same shared core and semantics as the
 * console PUT (partial update; the slug itself is not editable here).
 * Read-scope tokens get 403 `forbidden_scope` from the auth guard.
 */
export const PUT: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  // 404 before JSON parsing, mirroring the console PUT order.
  const existing = await getGuestBySlug(slug);
  if (!existing) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await updateGuestFromBody(slug, body, actor, { requestOrigin: new URL(request.url).origin });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};

/**
 * Delete a guest pass (scope `write`, Phase 2A): requires `confirm: true`
 * in the JSON body; the cascade (grants/devices/credentials/requests) is
 * the console `deleteGuest` core, audited as `guest.delete`.
 */
export const DELETE: APIRoute = async ({ request, params, clientAddress }) => {
  const auth = await authenticateApiToken(request, "write", clientAddress);
  if (!auth.ok) return auth.response;
  const actor = apiTokenActor(auth, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  let body: any = null;
  try {
    body = await request.json();
  } catch {
    body = null; // missing/unparseable body reads as confirm absent (400 in core)
  }

  const result = await deleteGuestCore(slug, { actor, confirm: body?.confirm === true, requireConfirm: true });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
