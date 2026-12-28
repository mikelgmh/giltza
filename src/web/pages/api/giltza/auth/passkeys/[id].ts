import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { deleteAdminCredential } from "@/db/admin-passkeys";
import { json } from "@/shared/giltza";

/**
 * DELETE /api/giltza/auth/passkeys/:id — revoke one administrator
 * passkey (lost authenticator). Requires a local admin session.
 * Password login is unaffected, so revoking the last passkey is safe.
 */
export const DELETE: APIRoute = async ({ params, request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  const id = Number(params.id);
  if (!Number.isInteger(id) || id <= 0) {
    return json({ error: "Invalid passkey id", code: "invalid_body" }, 400);
  }
  const removed = await deleteAdminCredential(id).catch(() => false);
  if (!removed) {
    return json({ error: "Passkey not found", code: "passkey_not_found" }, 404);
  }
  return json({ ok: true });
};
