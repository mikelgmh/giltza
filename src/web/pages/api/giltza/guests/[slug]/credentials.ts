import type { APIRoute } from "astro";
import { getGuestBySlug, listGuestCredentials } from "@/db";
import { getAdminUserId, isFromHa } from "@/shared/admin-auth";
import { getClientIp, json } from "@/shared/giltza";
import { adminSessionActor, revokeGuestPasskeyCore } from "@/shared/guest-api";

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
  const adminId = await getAdminUserId(request, cookies, clientAddress);
  if (!adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  const actor = adminSessionActor(adminId, getClientIp(request, clientAddress));
  const slug = params.slug;
  if (!slug) return json({ error: "Missing slug", code: "invalid_body" }, 400);
  // 404 before body parsing, exactly as before the core extraction.
  if (!(await getGuestBySlug(slug))) {
    return json({ error: "Guest not found", code: "guest_not_found" }, 404);
  }
  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const result = await revokeGuestPasskeyCore(slug, body?.credentialId, { actor });
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
