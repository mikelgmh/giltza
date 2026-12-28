import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { verifyMigrationSession, SESSION_COOKIE } from "@/shared/auth";
import { hasLocalAccount } from "@/db/local-account";
import { countAdminCredentials } from "@/db/admin-passkeys";
import { getEffectiveConfig, toOidcRelyingPartyConfig } from "@/shared/setup";
import { isOidcConfigComplete, isOidcLoginAllowed } from "@/shared/oidc";
import { json } from "@/shared/giltza";

/**
 * GET /api/giltza/auth/status — `{ admin, needsLocalAccount,
 * migrationSession, oidcLoginAvailable, passkeyLoginAvailable }` for the
 * console login gate. `migrationSession` is true when the caller holds
 * the scoped create-account-only credential: it is NOT admin, but the
 * gate should show the create-account form instead of asking for the HA
 * token again. `oidcLoginAvailable`/`passkeyLoginAvailable` only tell
 * the (unauthenticated) login page which extra sign-in buttons to show;
 * they reveal no secret and no identity.
 */
export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  const admin = (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
  const needsLocalAccount = !IS_ADDON && !(await hasLocalAccount().catch(() => true));
  const migrationSession =
    !IS_ADDON && !admin && (await verifyMigrationSession(cookies.get(SESSION_COOKIE)?.value).catch(() => false));
  let oidcLoginAvailable = false;
  let passkeyLoginAvailable = false;
  if (!IS_ADDON) {
    passkeyLoginAvailable = (await countAdminCredentials().catch(() => 0)) > 0;
    try {
      const cfg = toOidcRelyingPartyConfig(await getEffectiveConfig());
      oidcLoginAvailable = isOidcConfigComplete(cfg) && isOidcLoginAllowed(cfg, { sub: cfg.linkedSub });
    } catch {
      oidcLoginAvailable = false;
    }
  }
  return json({ admin, needsLocalAccount, migrationSession, oidcLoginAvailable, passkeyLoginAvailable });
};
