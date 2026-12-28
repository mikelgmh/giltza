import { lookup } from "node:dns/promises";
import { IS_ADDON, EXTERNAL_URL } from "@/env";
import { SESSION_COOKIE, MIGRATION_SUBJECT, getSessionSecret, verifyAdminSession, verifySession } from "@/shared/auth";
import type { APIRoute } from "astro";

/**
 * DEV ONLY backdoor (never set this in production): when the add-on is NOT
 * running AND `ALLOW_DEV_ADMIN=1` is exported, every request counts as admin.
 * Lets you browse the real console locally (`ALLOW_DEV_ADMIN=1 bun run dev:web`)
 * without logging in. Ignored entirely in add-on mode, and FORCIBLY DISABLED
 * when `NODE_ENV=production` (a loud fatal is logged once and access is
 * denied — fail closed rather than fail open).
 */
let _devBypassWarned = false;

function devBypass(): boolean {
  if (IS_ADDON || process.env.ALLOW_DEV_ADMIN !== "1") return false;
  if (process.env.NODE_ENV === "production") {
    if (!_devBypassWarned) {
      _devBypassWarned = true;
      console.error(
        "FATAL: ALLOW_DEV_ADMIN=1 is set while NODE_ENV=production. " +
          "The dev admin bypass is DISABLED in production — unset ALLOW_DEV_ADMIN to silence this.",
      );
    }
    return false;
  }
  return true;
}

/**
 * Whether this request arrives through the Home Assistant ingress proxy.
 *
 * The Supervisor validates the `ingress_session` cookie itself before
 * proxying, so a request that reaches us with an `X-Ingress-Path` header
 * *from the Supervisor* is already authenticated as the HA user.
 *
 * The header alone is NOT enough: once the add-on port is published
 * (reverse proxy / tunnel for public guest links), anyone who can reach the
 * port could forge it. Therefore, in add-on mode, the header is only
 * trusted when the TCP peer is the Supervisor container itself
 * (resolved via the `supervisor`/`hassio` hostnames on the hassio network).
 *
 * Fallbacks (dev/standalone only): loopback peers and missing client IPs
 * (tests, direct `bun run`) keep the old header-trust behaviour, because
 * there is no Supervisor to check against. In production the bun adapter
 * always provides a container IP.
 */
let _supervisorIps: Set<string> | null = null;

async function supervisorIps(): Promise<Set<string>> {
  if (_supervisorIps) return _supervisorIps;
  const ips = new Set<string>();
  for (const host of ["supervisor", "hassio"]) {
    try {
      const addrs = await lookup(host, { all: true });
      for (const a of addrs) ips.add(normalizeIp(a.address));
    } catch {
      // Not resolvable outside HassOS (dev/standalone) — handled below.
    }
  }
  _supervisorIps = ips;
  return ips;
}

function normalizeIp(ip: string): string {
  return ip.startsWith("::ffff:") ? ip.slice("::ffff:".length) : ip;
}

function isLoopback(ip: string): boolean {
  const n = normalizeIp(ip);
  return n === "127.0.0.1" || n === "::1" || n === "localhost";
}

/** Pure peer check, exported for tests: loopback is always trusted (dev). */
export function isLoopbackPeer(ip: string | undefined): boolean {
  return !!ip && isLoopback(ip);
}

/**
 * Same-origin check for session-cookie-authenticated state changes (CSRF).
 *
 * `SameSite=Lax` already blocks cross-site POST cookies in modern browsers;
 * this is the second layer for legacy browsers and edge cases: when the
 * browser sends an `Origin` (fetch/form POSTs) or `Referer`, its host must
 * match the server we reached (`Host` header, which the victim's browser sets
 * from the URL) or the configured public `EXTERNAL_URL`. Requests with
 * neither header (curl, non-browser API clients) are allowed through.
 *
 * `X-Forwarded-Host` is deliberately NOT trusted here: unlike `Host`, it can
 * be set by browser `fetch`, so an attacker could forge a match. Operators
 * behind a reverse proxy must preserve `Host` (see README); `EXTERNAL_URL`
 * covers proxies that rewrite it to an internal name.
 */
export function isSameOriginRequest(request: Request): boolean {
  const origin = request.headers.get("origin");
  const referer = request.headers.get("referer");
  const source = origin || referer;
  if (!source) return true;
  let sourceHost: string;
  try {
    sourceHost = new URL(source).host.toLowerCase();
  } catch {
    return false;
  }
  const candidates = new Set<string>();
  // The server we reached: `request.url` host (set by the framework from the
  // incoming request line/Host) plus the raw `Host` header when present.
  try {
    candidates.add(new URL(request.url).host.toLowerCase());
  } catch {
    return false; // unparseable request URL: deny
  }
  const host = request.headers.get("host")?.trim().toLowerCase();
  if (host) candidates.add(host);
  try {
    if (EXTERNAL_URL) candidates.add(new URL(EXTERNAL_URL).host.toLowerCase());
  } catch {
    /* misconfigured EXTERNAL_URL: ignore for this check */
  }
  return candidates.has(sourceHost);
}

export async function isFromHa(request: Request, clientAddress?: string): Promise<boolean> {
  if (devBypass()) return true;
  if (!IS_ADDON) return false;
  if (!request.headers.has("X-Ingress-Path")) return false;
  if (isLoopbackPeer(clientAddress)) return true;
  if (!clientAddress) return false;
  const trusted = await supervisorIps();
  if (trusted.size === 0) {
    // Fail CLOSED in add-on mode: if the Supervisor IPs cannot be resolved,
    // the ingress header proves nothing (anyone reaching the published port
    // could forge it). Deny instead of trusting. The header-trust fallback
    // only ever applies to non-add-on/dev, which returns earlier above.
    console.warn("admin-auth: cannot resolve Supervisor IP; denying ingress auth (fail-closed)");
    return false;
  }
  return trusted.has(normalizeIp(clientAddress));
}

/** Standalone session check: valid `session` cookie from the local login. */
export async function hasAdminSession(cookies: {
  get: (name: string) => { value: string } | undefined;
}): Promise<boolean> {
  if (devBypass()) return true;
  try {
    return await verifyAdminSession(cookies.get(SESSION_COOKIE)?.value);
  } catch {
    return false;
  }
}

/**
 * Admin identity for this request: `"ingress"` (add-on via Supervisor),
 * `"session"` (standalone local login), or `null`.
 */
export async function getAdminUserId(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<string | null> {
  if (await isFromHa(request, clientAddress)) return "ingress";
  if (!IS_ADDON && (await hasAdminSession(cookies))) return "session";
  return null;
}

/**
 * Guard for standalone-only local-account routes (passkeys, Pocket ID
 * linking): returns a ready-to-return Response when the request must
 * NOT proceed, or null when a valid local admin session is present.
 * The scoped migration credential is refused 403 by subject (it may
 * only create the first account); no/invalid session is 401. Callers
 * answer add-on mode (400 `not_needed`) before calling this.
 */
export async function requireLocalAdminSession(cookies: {
  get: (name: string) => { value: string } | undefined;
}): Promise<Response | null> {
  const token = cookies.get(SESSION_COOKIE)?.value;
  const secret = token ? await getSessionSecret().catch(() => "") : "";
  const parsed = token && secret ? verifySession(token, secret) : null;
  if (parsed?.subject === MIGRATION_SUBJECT) {
    return new Response(JSON.stringify({ error: "Forbidden", code: "forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!(await hasAdminSession(cookies).catch(() => false))) {
    return new Response(JSON.stringify({ error: "Your session has expired. Sign in again.", code: "unauthorized" }), {
      status: 401,
      headers: { "Content-Type": "application/json" },
    });
  }
  return null;
}

export async function requireAdmin(request: Request, clientAddress?: string): Promise<ReturnType<APIRoute>> {
  if (!(await isFromHa(request, clientAddress))) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }
  return null;
}
