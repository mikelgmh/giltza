import { lookup } from "node:dns/promises";
import { IS_ADDON } from "@/env";
import { verifySession } from "@/shared/auth";
import { SESSION_SECRET, ADMIN_ID } from "@/env";
import type { APIRoute } from "astro";

/**
 * DEV ONLY backdoor (never set this in production): when the add-on is NOT
 * running AND `ALLOW_DEV_ADMIN=1` is exported, every request counts as admin.
 * Lets you browse the real console locally (`ALLOW_DEV_ADMIN=1 bun run dev:web`)
 * without the Supervisor ingress headers. Ignored entirely in add-on mode.
 */
function devBypass(): boolean {
  return !IS_ADDON && process.env.ALLOW_DEV_ADMIN === "1";
}

/**
 * Whether this request arrives through the Home Assistant ingress proxy.
 *
 * The Supervisor validates the `ingress_session` cookie itself before
 * proxying, so a request that reaches us with an `X-Ingress-Path` header
 * *from the Supervisor* is already authenticated as the HA user.
 *
 * The header alone is NOT enough: once the add-on port is published
 * (reverse proxy / tunnel for public guest links), anyone who can reach
 * the port could forge it. Therefore, in add-on mode, the header is only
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

export async function isFromHa(request: Request, clientAddress?: string): Promise<boolean> {
  if (devBypass()) return true;
  if (!IS_ADDON) return false;
  if (!request.headers.has("X-Ingress-Path")) return false;
  if (isLoopbackPeer(clientAddress)) return true;
  const trusted = await supervisorIps();
  if (trusted.size === 0) {
    console.warn("admin-auth: cannot resolve Supervisor IP; trusting ingress header (dev fallback)");
    return true;
  }
  return trusted.has(normalizeIp(clientAddress));
}

export async function requireAdmin(request: Request, clientAddress?: string): Promise<ReturnType<APIRoute>> {
  if (!(await isFromHa(request, clientAddress))) {
    return new Response(JSON.stringify({ error: "Forbidden" }), { status: 403 });
  }
  return null;
}

export async function getAdminUserId(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<number | null> {
  if (await isFromHa(request, clientAddress)) {
    return ADMIN_ID;
  }
  if (!IS_ADDON) {
    const sessionCookie = cookies.get("session");
    if (!sessionCookie) return null;
    const session = verifySession(sessionCookie.value, SESSION_SECRET);
    if (!session) return null;
    if (session.userId === ADMIN_ID) return session.userId;
    // The admin may have been configured through the first-run wizard
    // (SQLite) instead of env/options: accept the effective admin too.
    try {
      const { getEffectiveConfig } = await import("./setup");
      const eff = await getEffectiveConfig();
      if (eff.adminId && session.userId === eff.adminId) return session.userId;
    } catch {
      // DB unavailable: fall through to null below.
    }
    return null;
  }
  return null;
}
