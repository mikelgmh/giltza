import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { getClientIp } from "@/shared/giltza";
import { OidcFlowError, startOidcFlow } from "@/shared/oidc-initiate";
import { deviceBindRateLimiter } from "@/shared/rate-limit";

/**
 * GET /api/giltza/auth/oidc/login — start a Pocket ID sign-in ceremony
 * (browser navigation): redirects to the provider's authorize endpoint.
 * The matching `sub` is checked against the linked identity in the
 * callback; anybody else Pocket ID authenticates is refused there.
 * Failures bounce back to /login with a generic `authError` param.
 */
export const GET: APIRoute = async ({ request, clientAddress }) => {
  const fail = () =>
    new Response(null, { status: 302, headers: { Location: "/login?authError=oidc_failed" } });
  if (IS_ADDON) return fail();

  const ip = getClientIp(request, clientAddress);
  const limited = deviceBindRateLimiter.check(`oidc-init:${ip}`);
  if (!limited.allowed) return fail();

  try {
    const { authorizeUrl } = await startOidcFlow(request, "login");
    return new Response(null, { status: 302, headers: { Location: authorizeUrl } });
  } catch (e) {
    const msg = e instanceof OidcFlowError ? `${e.code}: ${e.message}` : (e as Error)?.message || String(e);
    console.warn(`[oidc] login initiation failed: ${msg}`);
    return fail();
  }
};
