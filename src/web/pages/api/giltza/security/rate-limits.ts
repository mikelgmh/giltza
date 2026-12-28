import type { APIRoute } from "astro";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import { getRegisteredRateLimiter, listRegisteredRateLimiters } from "@/shared/rate-limit";

/**
 * Admin security panel data: live rate-limit buckets for every registered
 * limiter (in-memory, per process) plus cumulative counters. Keys are
 * parsed into their parts (ip / identity / slug) per limiter so the UI can
 * show who is blocked and why. POST resets one bucket (admin unblock).
 */

async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

function parseKey(name: string, key: string): { ip: string | null; identity: string | null; slug: string | null } {
  const out = { ip: null as string | null, identity: null as string | null, slug: null as string | null };
  const rest = (prefix: string) => (key.startsWith(prefix) ? key.slice(prefix.length) : null);
  switch (name) {
    case "login-ip": {
      const i = key.indexOf(":");
      if (i > 0) { out.ip = key.slice(0, i); out.identity = key.slice(i + 1); }
      break;
    }
    case "login-global": {
      out.identity = rest("global:");
      break;
    }
    case "open": {
      out.ip = key;
      break;
    }
    case "guest-access": {
      out.ip = rest("guest-access:");
      break;
    }
    case "device-bind": {
      out.ip = rest("guest-device:");
      break;
    }
    case "guest-password-ip": {
      const r = rest("guest-pw:");
      if (r) {
        const i = r.indexOf(":");
        if (i > 0) { out.ip = r.slice(0, i); out.slug = r.slice(i + 1); }
      }
      break;
    }
    case "guest-password-global": {
      out.slug = rest("guest-pw-global:");
      break;
    }
    default:
      break;
  }
  return out;
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  const now = Date.now();
  const limiters = listRegisteredRateLimiters().map(({ name, limiter }) => ({
    name,
    maxAttempts: limiter.maxAttempts,
    windowMs: limiter.windowMs,
    stats: limiter.stats(),
    buckets: limiter
      .snapshot()
      .filter((b) => now - b.firstAttempt <= limiter.windowMs)
      .map((b) => ({
        key: b.key,
        ...parseKey(name, b.key),
        count: b.count,
        blocked: b.count > limiter.maxAttempts,
        resetAt: new Date(b.resetAt).toISOString(),
        retryAfterSec: b.count > limiter.maxAttempts ? Math.max(0, Math.ceil((b.resetAt - now) / 1000)) : 0,
      }))
      .sort((a, b2) => Number(b2.blocked) - Number(a.blocked) || b2.count - a.count),
  }));

  return json({ generatedAt: new Date(now).toISOString(), limiters });
};

export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const name = typeof body?.limiter === "string" ? body.limiter : "";
  const key = typeof body?.key === "string" ? body.key : "";
  const limiter = getRegisteredRateLimiter(name);
  if (!limiter) {
    return json({ error: "Unknown limiter", code: "not_found" }, 404);
  }
  if (!key) {
    return json({ error: "key required", code: "invalid_body" }, 400);
  }
  limiter.reset(key);
  return json({ success: true });
};
