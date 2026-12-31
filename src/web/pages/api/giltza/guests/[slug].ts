import type { APIRoute } from "astro";
import { getGuestBySlug } from "@/db";
import { getAdminUserId } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { adminSessionActor, deleteGuestCore, patchGuestActive, updateGuestFromBody } from "@/shared/guest-api";

// Thin wrappers: the shared cores in `@/shared/guest-api` hold the toggle and
// full-update contracts and back console, v1 and MCP alike.

export const PATCH: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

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

export const PUT: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  // 404 before JSON parsing, exactly as the pre-extraction route behaved.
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


export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  // Console delete keeps its historical no-confirm behaviour; the shared
  // core adds the Phase 2 audit entry (session actor) before the cascade.
  const result = await deleteGuestCore(slug, { actor });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
