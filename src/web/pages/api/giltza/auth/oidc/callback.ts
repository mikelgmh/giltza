import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { setConfig } from "@/db";
import { createAdminSession, verifyAdminSession, SESSION_COOKIE } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { getClientIp } from "@/shared/giltza";
import { loginGlobalRateLimiter, loginRateLimiter } from "@/shared/rate-limit";
import { getEffectiveConfig, toOidcRelyingPartyConfig } from "@/shared/setup";
import {
  authenticateOidcCallback,
  fetchOidcDiscovery,
  isOidcConfigComplete,
  isOidcLoginAllowed,
  takeOidcState,
  type OidcIntent,
} from "@/shared/oidc";

/**
 * GET /api/giltza/auth/oidc/callback — the provider redirects the
 * browser here with `code` + `state` after Pocket ID sign-in.
 *
 * - intent "login": the verified identity must be the LINKED Pocket ID
 *   account; on success the ordinary admin session cookie is issued
 *   and the browser lands on the console.
 * - intent "link": a valid admin session must still be present (same
 *   browser that passed the step-up); the verified identity becomes
 *   the linked one and the browser lands on the console.
 *
 * Every failure is a generic redirect — details only reach the server
 * log, never the browser (no oracle about which check failed).
 */
function fail(intent: OidcIntent | null): Response {
  const location =
    intent === "link" ? "/?authError=oidc_link_failed" : "/login?authError=oidc_failed";
  return new Response(null, { status: 302, headers: { Location: location } });
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) return fail("login");

  let params: URLSearchParams;
  try {
    params = new URL(request.url).searchParams;
  } catch {
    return fail(null);
  }
  const code = params.get("code") ?? "";
  const state = params.get("state") ?? "";
  const record = state ? takeOidcState(state) : null;
  if (!record || !code || params.has("error")) {
    return fail(record?.intent ?? null);
  }

  // Login-intent callbacks share the brute-force buckets (`oidc` identity).
  const ip = getClientIp(request, clientAddress);
  const key = `${ip}:oidc`;
  const globalKey = "global:oidc";
  if (record.intent === "login") {
    const gate = loginRateLimiter.check(key);
    const globalGate = loginGlobalRateLimiter.check(globalKey);
    if (!gate.allowed || !globalGate.allowed) return fail("login");
  }

  try {
    const eff = await getEffectiveConfig();
    const cfg = toOidcRelyingPartyConfig(eff);
    if (!isOidcConfigComplete(cfg)) {
      console.warn("[oidc] callback: provider config incomplete");
      return fail(record.intent);
    }
    const discovery = await fetchOidcDiscovery(cfg.issuerUrl);
    const identity = await authenticateOidcCallback({ cfg, discovery, code, record });

    if (record.intent === "link") {
      const token = cookies.get(SESSION_COOKIE)?.value;
      if (!(await verifyAdminSession(token).catch(() => false))) {
        console.warn("[oidc] callback: link without a valid admin session");
        return fail("link");
      }
      await setConfig("oidc_linked_sub", identity.sub);
      await setConfig("oidc_linked_email", identity.email);
      return new Response(null, { status: 302, headers: { Location: "/?oidcLinked=1" } });
    }

    if (!isOidcLoginAllowed(cfg, identity)) {
      console.warn("[oidc] callback: Pocket ID identity is not the linked account");
      return fail("login");
    }
    loginRateLimiter.reset(key);
    loginGlobalRateLimiter.reset(globalKey);
    const session = await createAdminSession();
    return new Response(null, {
      status: 302,
      headers: { Location: "/", "Set-Cookie": sessionCookieHeader(session, request) },
    });
  } catch (e) {
    console.warn(`[oidc] callback failed (${record.intent}): ${(e as Error)?.message || String(e)}`);
    return fail(record.intent);
  }
};
