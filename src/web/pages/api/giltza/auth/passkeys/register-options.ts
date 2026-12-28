import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { getSoleLocalAccountRow } from "@/db/local-account";
import { listAdminCredentials } from "@/db/admin-passkeys";
import { json } from "@/shared/giltza";
import { createAdminRegistrationOptions, resolveWebAuthnConfig } from "@/shared/webauthn";

/**
 * POST /api/giltza/auth/passkeys/register-options — registration options
 * for a new administrator passkey. Requires a valid local admin session
 * (standalone only): only someone already signed in as the administrator
 * may enroll another way in. Password login always remains available.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Passkeys are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  const row = await getSoleLocalAccountRow().catch(() => null);
  if (!row) {
    return json({ error: "No local administrator account exists", code: "not_needed" }, 400);
  }
  const config = await resolveWebAuthnConfig(request);
  if (!config) {
    return json(
      { error: "Passkeys need an https public URL (a domain, not an IP or plain http)", code: "passkey_not_configured" },
      500,
    );
  }
  const userId = new TextEncoder().encode(row.id ? String(row.id) : row.username);
  const options = await createAdminRegistrationOptions({
    username: row.username,
    userId,
    config,
    existing: await listAdminCredentials(),
  });
  return json(options);
};
