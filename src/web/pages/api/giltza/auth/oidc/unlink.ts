import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { setConfig } from "@/db";
import { json } from "@/shared/giltza";

/**
 * POST /api/giltza/auth/oidc/unlink — remove the linked Pocket ID
 * identity (Ajustes). Requires a local admin session. Password login
 * is unaffected; Pocket ID sign-in simply stops being available.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Pocket ID linking is not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  await setConfig("oidc_linked_sub", "");
  await setConfig("oidc_linked_email", "");
  return json({ ok: true });
};
