import type { APIRoute } from "astro";
import { getGuestBySlug } from "@/db";
import { authenticateApiToken, requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { guestWithMeta, patchGuestActive } from "@/shared/guest-api";

/**
 * Single guest read (scope `read`) / active toggle (scope `write`).
 * T16: read-scope tokens get the read projection (no slug / exact geo);
 * write tokens keep the full payload.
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
  const denied = await requireApiToken(request, "write", clientAddress);
  if (denied) return denied;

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

  const result = await patchGuestActive(slug, body);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
