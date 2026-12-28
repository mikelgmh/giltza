import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { requireLocalAdminSession } from "@/shared/admin-auth";
import { getSoleLocalAccountRow } from "@/db/local-account";
import { verifyGuestPassword } from "@/db/guests";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { OidcFlowError, startOidcFlow } from "@/shared/oidc-initiate";

/**
 * POST /api/giltza/auth/oidc/link — start LINKING a Pocket ID identity
 * to the local administrator. Step-up: a valid admin session AND the
 * current local password are both required (the password check shares
 * the login rate-limit buckets under `local:<username>`, like
 * change-password). Returns the provider authorize URL; the browser
 * navigates there, signs in with Pocket ID, and the callback stores
 * that identity as the linked one. JSON (not a redirect) because the
 * step-up password arrives in a POST body.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Pocket ID linking is not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const guard = await requireLocalAdminSession(cookies, request, clientAddress);
  if (guard) return guard;

  const row = await getSoleLocalAccountRow().catch(() => null);
  if (!row) {
    return json({ error: "No local administrator account exists", code: "not_needed" }, 400);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const currentPassword = typeof body?.currentPassword === "string" ? body.currentPassword : "";
  if (!currentPassword) {
    return json({ error: "currentPassword is required", code: "invalid_body", field: "currentPassword" }, 400);
  }

  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);
  const key = `${ip}:local:${row.username}`;
  const globalKey = `global:local:${row.username}`;
  const gate = loginRateLimiter.check(key);
  const globalGate = loginGlobalRateLimiter.check(globalKey);
  const blocked = !gate.allowed ? gate : !globalGate.allowed ? globalGate : null;
  if (blocked) {
    return json(
      { error: "Too many attempts. Try again later.", code: "rate_limited", retryAfter: blocked.retryAfter },
      429,
    );
  }
  if (!verifyGuestPassword(currentPassword, row.passwordHash)) {
    return json(
      { error: "Current password is incorrect", code: "invalid_current_password", field: "currentPassword" },
      401,
    );
  }
  loginRateLimiter.reset(key);
  loginGlobalRateLimiter.reset(globalKey);

  try {
    const { authorizeUrl } = await startOidcFlow(request, "link");
    return json({ ok: true, authorizeUrl });
  } catch (e) {
    if (e instanceof OidcFlowError && e.code === "oidc_not_configured") {
      return json(
        { error: "Configure Pocket ID (issuer, client ID and secret) in Ajustes before linking", code: "oidc_not_configured" },
        400,
      );
    }
    const msg = e instanceof OidcFlowError ? `${e.code}: ${e.message}` : (e as Error)?.message || String(e);
    console.warn(`[oidc] link initiation failed: ${msg}`);
    return json({ error: "Could not reach the Pocket ID provider. Check the issuer URL in Ajustes.", code: "oidc_unreachable" }, 502);
  }
};
