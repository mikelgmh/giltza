import type { APIRoute } from "astro";
import { requireApiToken } from "@/shared/api-auth";
import { json } from "@/shared/giltza";
import { createGuestFromBody, listGuestsWithMeta } from "@/shared/guest-api";

/**
 * Programmatic guest API (Bearer token, scope `read` / `write`).
 * Identical payloads and error codes to the admin console endpoints —
 * the shared cores in `@/shared/guest-api` back both surfaces.
 */
export const GET: APIRoute = async ({ request }) => {
  const denied = await requireApiToken(request, "read");
  if (denied) return denied;

  return json(await listGuestsWithMeta());
};

export const POST: APIRoute = async ({ request }) => {
  const denied = await requireApiToken(request, "write");
  if (denied) return denied;

  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }

  const result = await createGuestFromBody(body);
  return result.ok
    ? json(result.body, result.status)
    : json({ error: result.error, code: result.code }, result.status);
};
