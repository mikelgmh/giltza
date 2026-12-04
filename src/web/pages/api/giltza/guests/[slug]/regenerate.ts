import type { APIRoute } from "astro";
import { getGuestEntities, isGuestAccessValid, regenerateGuestSlug } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/**
 * Admin: rotates a guest link. Mints a fresh unique slug and moves the
 * grants to it; device bindings are dropped so the new link binds once on
 * its first visit. Bumps `updated_at` and returns the full guest (same
 * shape as PUT).
 */
export const POST: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }

  const rotated = await regenerateGuestSlug(slug);
  if (!rotated) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  return json({ ...rotated, valid: isGuestAccessValid(rotated), entities: await getGuestEntities(rotated.slug) });
};
