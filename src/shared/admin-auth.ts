import { lookup } from "node:dns/promises";
import { IS_ADDON, EXTERNAL_URL } from "@/env";
import { SESSION_COOKIE, MIGRATION_SUBJECT, getSessionSecret, verifyAdminSession, verifySession } from "@/shared/auth";
import type { APIRoute } from "astro";

/**
 * DEV ONLY backdoor (never set this in production): when the add-on is NOT
 * running AND `ALLOW_DEV_ADMIN=1` is exported, a request counts as admin
 * ONLY when its effective client peer is real loopback (T14). Lets you
 * browse the real console locally (`ALLOW_DEV_ADMIN=1 bun run dev:web`)
 * without logging in. Ignored entirely in add-on mode, FORCIBLY DISABLED
 * when `NODE_ENV=production` (a loud fatal is logged once and access is
 * denied — fail closed rather than fail open), and denied for any
 * non-loopback peer even with `NODE_ENV` unset: a LAN/public peer with
 * `ALLOW_DEV_ADMIN=1` no longer gets in. Deployment note: operators who
 * relied on reaching the dev console from another LAN machine must now
 * browse from the host itself (or tunnel to loopback) or use a real login.
 */
let _devBypassWarned = false;

async function devBypass(request?: Request, clientAddress?: string): Promise<boolean> {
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
  return isEffectiveLoopback(request, clientAddress);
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
 * port could forge it. Therefore, in add-on mode (T15), the header is
 * trusted ONLY when the TCP peer is the Supervisor container itself
 * (resolved via the `supervisor`/`hassio` hostnames on the hassio network)
 * — the loopback shortcut no longer applies in add-on mode, so a loopback
 * peer (e.g. a same-host proxy forwarding a forged header) is denied
 * unless it actually is the Supervisor, and unresolvable Supervisor IPs
 * fail closed.
 *
 * Standalone/dev fallback (no Supervisor to check against): the header is
 * trusted only from an effective loopback peer (see
 * `isEffectiveLoopback`) and never when `NODE_ENV=production`. This keeps
 * the tests/wizard local flow working (the wizard's own T1 gate in
 * create-local-account.ts judges loopback the same way) without opening
 * the production standalone path.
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

/** Pure peer check, exported for tests: true for raw loopback addresses. */
export function isLoopbackPeer(ip: string | undefined): boolean {
  return !!ip && isLoopback(ip);
}

/**
 * Effective-loopback check (T14/T15), reusing the client-IP semantics of
 * `getClientIp` in `@/shared/giltza` via a dynamic import (the same trick
 * giltza.ts itself uses for `@/db/*`/`./setup`, avoiding import cycles
 * through the auth-adjacent modules):
 *
 * - No socket peer (or `"unknown"`): fail closed — headers alone prove
 *   nothing, because a direct caller can forge `X-Forwarded-For`.
 * - Loopback socket: loopback effective client, unless forwarding headers
 *   claim a non-loopback client (same-host reverse proxy forwarding a
 *   public client), in which case the forwarded address decides.
 * - Non-loopback socket: the socket itself is the client unless it is a
 *   trusted proxy (`TRUSTED_PROXIES`); `getClientIp` only honours
 *   `X-Forwarded-For`/`X-Real-Ip` from loopback/trusted sockets and
 *   returns the (non-loopback) socket for untrusted direct peers, so a
 *   forged `X-Forwarded-For: 127.0.0.1` from a LAN peer stays denied.
 */
async function isEffectiveLoopback(request?: Request, clientAddress?: string): Promise<boolean> {
  if (!clientAddress || clientAddress === "unknown") return false;
  if (!request) return isLoopbackPeer(clientAddress);
  const { getClientIp } = await import("@/shared/giltza");
  if (isLoopbackPeer(clientAddress)) {
    const forwardedPresent =
      !!(request.headers.get("x-forwarded-for") ?? "").trim() || !!(request.headers.get("x-real-ip") ?? "").trim();
    // Bare loopback socket (direct local dev hit; `getClientIp` answers
    // "unknown" there) counts on its own; with forwarding headers present
    // the forwarded address decides.
    if (!forwardedPresent) return true;
  }
  return isLoopbackPeer(getClientIp(request, clientAddress));
}

export interface IngressTrustInput {
  isAddon: boolean;
  hasIngressHeader: boolean;
  clientAddress?: string | null;
  /** Resolved Supervisor IPs (add-on mode). Null/empty = unresolved: fail closed. */
  supervisorIps?: ReadonlySet<string> | null;
  /** Effective-loopback verdict (standalone mode; see `isEffectiveLoopback`). */
  effectiveLoopback?: boolean;
}

/**
 * Pure ingress-peer verdict, exported for tests (add-on mode cannot be
 * entered in unit tests, where `IS_ADDON` is frozen at import):
 * - header absent: never trusted;
 * - standalone: trusted only when the effective client is loopback;
 * - add-on: trusted only when the socket peer is a resolved Supervisor IP
 *   (fail closed when the set is missing/empty — DNS failure denies).
 */
export function isTrustedIngressPeer(input: IngressTrustInput): boolean {
  if (!input.hasIngressHeader) return false;
  if (!input.isAddon) return input.effectiveLoopback === true;
  const peer = input.clientAddress;
  if (!peer || peer === "unknown") return false;
  if (!input.supervisorIps || input.supervisorIps.size === 0) return false;
  return input.supervisorIps.has(normalizeIp(peer));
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
  if (await devBypass(request, clientAddress)) return true;
  if (!request.headers.has("X-Ingress-Path")) return false;
  if (!IS_ADDON) {
    // Standalone/dev only (T15): header + effective loopback, and never in
    // production — the artifacts now set NODE_ENV=production, so a deployed
    // standalone must not mint admin from a forgeable header.
    if (process.env.NODE_ENV === "production") return false;
    return isTrustedIngressPeer({
      isAddon: false,
      hasIngressHeader: true,
      clientAddress,
      effectiveLoopback: await isEffectiveLoopback(request, clientAddress),
    });
  }
  // Add-on mode (T15): NO loopback shortcut — the resolved Supervisor peer
  // is always required.
  if (!clientAddress) return false;
  const trusted = await supervisorIps();
  if (trusted.size === 0) {
    // Fail CLOSED in add-on mode: if the Supervisor IPs cannot be resolved,
    // the ingress header proves nothing (anyone reaching the published port
    // could forge it). Deny instead of trusting.
    console.warn("admin-auth: cannot resolve Supervisor IP; denying ingress auth (fail-closed)");
    return false;
  }
  return isTrustedIngressPeer({
    isAddon: true,
    hasIngressHeader: true,
    clientAddress,
    supervisorIps: trusted,
  });
}

/**
 * Standalone session check: valid `session` cookie from the local login.
 * `request`/`clientAddress` are optional so existing cookie-only callers
 * keep working with real sessions; the dev bypass, however, now needs a
 * proven effective-loopback peer, so callers that can supply them should.
 */
export async function hasAdminSession(
  cookies: {
    get: (name: string) => { value: string } | undefined;
  },
  request?: Request,
  clientAddress?: string,
): Promise<boolean> {
  if (await devBypass(request, clientAddress)) return true;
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
  if (!IS_ADDON && (await hasAdminSession(cookies, request, clientAddress))) return "session";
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
export async function requireLocalAdminSession(
  cookies: {
    get: (name: string) => { value: string } | undefined;
  },
  request?: Request,
  clientAddress?: string,
): Promise<Response | null> {
  const token = cookies.get(SESSION_COOKIE)?.value;
  const secret = token ? await getSessionSecret().catch(() => "") : "";
  const parsed = token && secret ? verifySession(token, secret) : null;
  if (parsed?.subject === MIGRATION_SUBJECT) {
    return new Response(JSON.stringify({ error: "Forbidden", code: "forbidden" }), {
      status: 403,
      headers: { "Content-Type": "application/json" },
    });
  }
  if (!(await hasAdminSession(cookies, request, clientAddress).catch(() => false))) {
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
