import type { APIRoute } from "astro";
import { listApiTokens, revokeApiToken } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/** Soft-revoke an API token (session/ingress admin only). Idempotent. */
export const DELETE: APIRoute = async ({ request, cookies, params, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const id = Number(params.id);
  if (!params.id || !Number.isInteger(id) || id < 1) {
    return json({ error: "Invalid token id", code: "invalid_body" }, 400);
  }

  const exists = (await listApiTokens()).some((t) => t.id === id);
  if (!exists) {
    return json({ error: "Token not found", code: "token_not_found" }, 404);
  }

  await revokeApiToken(id);
  return json({ success: true });
};
