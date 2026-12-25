import { SESSION_COOKIE, SESSION_TTL } from "./auth";

/** Whether the login itself arrived over HTTPS (direct or via proxy header). */
export function isSecureRequest(request: Request | undefined): boolean {
  try {
    if (!request) return false;
    if (new URL(request.url).protocol === "https:") return true;
  } catch {
    /* fall through to the proxy header */
  }
  const proto = request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
  return proto === "https";
}

/**
 * `session` cookie header value. `Secure` is set only when the request
 * arrived over HTTPS, so plain `http://` LAN origins keep working. Behind a
 * TLS-terminating proxy the `X-Forwarded-Proto: https` header (set by
 * Caddy/Nginx/Cloudflare) triggers it — the proxy MUST send it (see README).
 */
export function sessionCookieHeader(value: string, request?: Request, ttlMs: number = SESSION_TTL): string {
  const secure = isSecureRequest(request);
  return `${SESSION_COOKIE}=${value}; Path=/; HttpOnly; SameSite=Lax; Max-Age=${Math.floor(ttlMs / 1000)}${secure ? "; Secure" : ""}`;
}
