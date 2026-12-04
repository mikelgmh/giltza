import { IS_ADDON } from "@/env";
import { verifySession } from "@/shared/auth";
import { SESSION_SECRET, ADMIN_ID } from "@/env";
import type { APIRoute } from "astro";

/**
 * Whether this request arrives through the Home Assistant ingress proxy.
 *
 * The Supervisor validates the `ingress_session` cookie itself before
 * proxying, so a request that reaches us with an `X-Ingress-Path` header
 * is already authenticated as the HA user.
 *
 * IMPORTANT: this is only trustworthy when the add-on port is NOT directly
 * reachable (no `host_network`, no published ports). Anyone who can reach
 * the port directly could forge this header. Keep `host_network: false`
 * in config.yaml so traffic can only arrive via the Supervisor.
 */
export function isFromHa(request: Request): boolean {
  if (!IS_ADDON) return false;
  return request.headers.has("X-Ingress-Path");
}

export function requireAdmin(request: Request): ReturnType<APIRoute> {
  if (!isFromHa(request)) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }
  return null;
}

export function getAdminUserId(request: Request, cookies: { get: (name: string) => { value: string } | undefined }): number | null {
  if (isFromHa(request)) {
    return ADMIN_ID;
  }
  if (!IS_ADDON) {
    const sessionCookie = cookies.get("session");
    if (!sessionCookie) return null;
    const session = verifySession(sessionCookie.value, SESSION_SECRET);
    if (!session) return null;
    if (session.userId !== ADMIN_ID) return null;
    return session.userId;
  }
  return null;
}
