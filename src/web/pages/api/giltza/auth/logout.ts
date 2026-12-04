import type { APIRoute } from "astro";
import { SESSION_COOKIE } from "@/shared/auth";
import { json } from "@/shared/giltza";

/** POST /api/giltza/auth/logout — clears the standalone admin session. */
export const POST: APIRoute = async () => {
  return new Response(JSON.stringify({ ok: true }), {
    status: 200,
    headers: {
      "Content-Type": "application/json",
      "Set-Cookie": `${SESSION_COOKIE}=; Path=/; HttpOnly; SameSite=Lax; Max-Age=0`,
    },
  });
};

export const GET: APIRoute = async () => json({ error: "Use POST", code: "invalid_body" }, 405);
