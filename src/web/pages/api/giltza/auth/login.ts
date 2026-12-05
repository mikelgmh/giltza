import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { isFromHa } from "@/shared/admin-auth";
import { SESSION_COOKIE, SESSION_TTL, createAdminSession } from "@/shared/auth";
import { probeHaAdmin } from "@/shared/setup";
import { getEffectiveConfig } from "@/shared/setup";
import { json } from "@/shared/giltza";

function isSecureRequest(request: Request | undefined): boolean {
  try {
    if (!request) return false;
    if (new URL(request.url).protocol === "https:") return true;
  } catch {
    /* fall through to the proxy header */
  }
  const proto = request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

function cookieHeader(value: string, maxAgeSec: number, secure: boolean): string {
  // `Secure` is set only when the login itself arrived over HTTPS, so plain
  // `http://` LAN origins keep working. Behind a TLS-terminating proxy the
  // `X-Forwarded-Proto: https` header (set by Caddy/Nginx/Cloudflare) triggers
  // it — the proxy MUST be configured to send it (see README).
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${maxAgeSec}${secure ? "; Secure" : ""}`;
}

/**
 * POST /api/giltza/auth/login — standalone admin login with Home Assistant.
 *
 * Body: `{ haUrl?, haToken? }`. Missing fields fall back to the stored
 * effective config (env/DB), so a returning admin can log in with just the
 * token. The credential is validated live against Home Assistant
 * (`GET {haUrl}/api/config`); on success the server answers with an
 * HttpOnly `session` cookie. In add-on mode this endpoint is unnecessary
 * (ingress is the admin path) and returns 400.
 *
 * Admin scoping: HA plain REST proves the caller holds a valid HA
 * credential. When the websocket check (`auth/current_user` →
 * `is_admin`) can run, non-admin HA users are rejected with 403; when it
 * cannot run (no WS support through the current path), any valid HA token
 * is accepted — see DOCS.md ("Login HA en standalone").
 */
export const POST: APIRoute = async ({ request, cookies }) => {
  if (IS_ADDON || (await isFromHa(request))) {
    return json({ error: "Login is not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const eff = await getEffectiveConfig();
  const url = (typeof body?.haUrl === "string" && body.haUrl.trim()) || eff.haUrl;
  const token = (typeof body?.haToken === "string" && body.haToken.trim()) || eff.haToken;
  if (!url || !token) {
    return json({ error: "haUrl and haToken are required", code: "invalid_body", field: "haUrl" }, 400);
  }

  const probe = await probeHaAdmin(url.trim().replace(/\/+$/, ""), token);
  if (!probe.ok) {
    return json({ error: probe.error, code: "invalid_credentials" }, 401);
  }
  if (probe.isAdmin === false) {
    return json({ error: "This Home Assistant user is not an administrator", code: "not_admin" }, 403);
  }

  const session = await createAdminSession();
  const headers = {
    "Set-Cookie": cookieHeader(session, Math.floor(SESSION_TTL / 1000), isSecureRequest(request)),
  };
  return new Response(
    JSON.stringify({ ok: true, adminRestricted: probe.isAdmin === null }),
    { status: 200, headers: { "Content-Type": "application/json", ...headers } },
  );
};
