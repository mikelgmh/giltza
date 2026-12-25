import type { APIRoute } from "astro";
import { SESSION_COOKIE, revokeSession } from "@/shared/auth";
import { json } from "@/shared/giltza";

/**
 * POST /api/giltza/auth/logout — revokes the presented session server-side
 * (durable denylist, see `revokeSession` in shared/auth) AND clears the
 * cookie. A copied cookie therefore stops working immediately, not just
 * in this browser.
 */
export const POST: APIRoute = async ({ request, cookies }) => {
  await revokeSession(cookies?.get?.(SESSION_COOKIE)?.value);
  // Mirror the `Secure` attribute used at login (a `Secure` cookie can only
  // be cleared by a `Secure` Set-Cookie). Best-effort HTTPS detection: the
  // request URL protocol or `X-Forwarded-Proto` from the reverse proxy.
  let secure = false;
  try {
    if (request && new URL(request.url).protocol === "https:") secure = true;
  } catch {
    /* ignore */
  }
  if (!secure) {
    const proto = request?.headers.get("x-forwarded-proto")?.split(",")[0]?.trim().toLowerCase();
    secure = proto === "https";
  }
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0${secure ? "; Secure" : ""}`,
    },
  });
};

export const GET: APIRoute = async () => json({ error: "Use POST", code: "invalid_body" }, 405);
