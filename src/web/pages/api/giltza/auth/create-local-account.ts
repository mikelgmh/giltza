import type { APIRoute } from "astro";
import { IS_ADDON } from "@/env";
import { getAdminUserId } from "@/shared/admin-auth";
import { validateLocalAccountFields, normalizeLocalUsername } from "@/shared/local-account";
import { createLocalAccount, hasLocalAccount } from "@/db/local-account";
import { json } from "@/shared/giltza";

/**
 * POST /api/giltza/auth/create-local-account — one-time creation of the
 * standalone local administrator account for a legacy install (HA config
 * already stored by the old flow, no local account yet).
 *
 * Requires an existing admin session (live pre-update session or the
 * session issued by the one-time legacy HA-token login). Refused once a
 * local account exists, and refused in add-on mode (ingress needs none).
 * The password is stored only as a scrypt hash; it is never logged.
 */
export const POST: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (IS_ADDON) {
    return json({ error: "Local accounts are not needed in add-on mode (open via Ingress)", code: "not_needed" }, 400);
  }
  const admin = await getAdminUserId(request, cookies, clientAddress);
  if (admin !== "session") {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (await hasLocalAccount().catch(() => false)) {
    return json(
      { error: "A local administrator account already exists", code: "account_exists", field: "localUsername" },
      409,
    );
  }

  let body: any = {};
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const username = typeof body?.username === "string" ? body.username : "";
  const password = typeof body?.password === "string" ? body.password : "";
  const errors = validateLocalAccountFields(username, password);
  if (errors.length > 0) {
    const first = errors[0]!;
    return json({ error: first.message, code: "invalid_body", field: first.field, detail: errors }, 400);
  }
  try {
    const acc = await createLocalAccount(username, password);
    return json({ ok: true, username: acc.username || normalizeLocalUsername(username) });
  } catch (e) {
    const err = e as Error & { code?: string; field?: string };
    if (err.code === "account_exists") {
      return json({ error: err.message, code: "account_exists", field: "localUsername" }, 409);
    }
    return json({ error: err.message || "Could not create the local account", code: "invalid_body", field: err.field ?? "localUsername" }, 400);
  }
};
