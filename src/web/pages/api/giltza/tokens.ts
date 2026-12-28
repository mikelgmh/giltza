import type { APIRoute } from "astro";
import { createApiToken, listApiTokens, type ApiTokenScope } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";

/**
 * Admin (session/ingress) token management for the programmatic v1 API.
 * The plaintext token is returned exactly once, in the POST response;
 * lists only ever expose the display prefix, never hashes or plaintext.
 */
async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

  return json(await listApiTokens());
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

  const name = typeof body?.name === "string" ? body.name.trim() : "";
  if (!name || name.length > 120) {
    return json({ error: "name required (max 120 chars)", code: "invalid_body" }, 400);
  }
  const scope: ApiTokenScope = body?.scope === undefined ? "read" : body.scope;
  if (scope !== "read" && scope !== "write") {
    return json({ error: "scope must be read or write", code: "invalid_body" }, 400);
  }

  const created = await createApiToken(name, scope);
  return json(created, 201);
};
