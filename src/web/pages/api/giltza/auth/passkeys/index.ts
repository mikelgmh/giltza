import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { listAdminCredentials } from "@/db/admin-passkeys";
import { json } from "@/shared/giltza";

/**
 * GET /api/giltza/auth/passkeys — list the administrator's passkeys
 * (metadata only, never public keys). Requires a local admin session.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  const credentials = await listAdminCredentials();
  return json({
    passkeys: credentials.map((c) => ({
      id: c.id,
      label: c.label,
      deviceType: c.deviceType,
      backedUp: c.backedUp,
      createdAt: c.createdAt,
      lastUsedAt: c.lastUsedAt,
    })),
  });
};
