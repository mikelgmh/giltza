import type { APIRoute } from "astro";
import { getGuestBySlug, setGuestActive, deleteGuest } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/llave";

export const PATCH: APIRoute = async ({ request, cookies, params }) => {
  if (!isFromHa(request) && !getAdminUserId(request, cookies)) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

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
  if (typeof body?.active !== "boolean") {
    return json({ error: "active (boolean) required", code: "invalid_body" }, 400);
  }

  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  await setGuestActive(slug, body.active);
  return json(await getGuestBySlug(slug));
};

export const DELETE: APIRoute = async ({ request, cookies, params }) => {
  if (!isFromHa(request) && !getAdminUserId(request, cookies)) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const slug = params.slug;
  if (!slug) {
    return json({ error: "Missing slug", code: "invalid_body" }, 400);
  }
  const guest = await getGuestBySlug(slug);
  if (!guest) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }

  await deleteGuest(slug);
  return json({ success: true });
};
