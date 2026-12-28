import type { APIRoute } from "astro";
import { deleteGuestCredential, getGuestBySlug, listGuestCredentials } from "@/db";
import { getAdminUserId, isFromHa } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/** Admin: list passkey credentials of a guest (public keys never leave). */
export const GET: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const slug = params.slug;
  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);
  if (!(await getGuestBySlug(slug))) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  const credentials = await listGuestCredentials(slug);
  return json({
    count: credentials.length,
    credentials: credentials.map((c) => ({
      id: c.id,
      credentialId: c.credentialId,
      label: c.label,
      deviceType: c.deviceType,
      backedUp: c.backedUp,
      transports: c.transports,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    })),
  });
};

/** Admin recovery: revoke ONE passkey (e.g. a lost phone) without unlinking the rest. */
export const DELETE: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const slug = params.slug;
  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);
  if (!(await getGuestBySlug(slug))) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const credentialId = typeof body?.credentialId === "string" ? body.credentialId : "";
  if (!credentialId) return json({ error: "credentialId required", code: "invalid_body" }, 400);
  const removed = await deleteGuestCredential(slug, credentialId);
  if (!removed) return json({ error: "Credential not found", code: "credential_not_found" }, 404);
  return json({ success: true, removed: 1 });
};
