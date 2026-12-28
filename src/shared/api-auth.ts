import { findApiTokenByHash, formatDbTimestamp, hashApiToken, touchApiToken, type ApiTokenScope } from "@/db/api-tokens";
import { json } from "@/shared/giltza";

/**
 * Bearer-token authentication for the programmatic `/api/v1/*` surface.
 * Tokens are created/revoked from the admin console (session-authenticated
 * `/api/giltza/tokens`); this guard is the only door for external callers
 * such as the Home Assistant integration. `write` implies `read`.
 */

export interface ApiAuthOk {
  ok: true;
  tokenId: number;
  name: string;
  scope: ApiTokenScope;
}

export type ApiAuthResult = ApiAuthOk | { ok: false; response: Response };

function fail(error: string, code: string, status: number): ApiAuthResult {
  return { ok: false, response: json({ error, code }, status) };
}

export async function authenticateApiToken(request: Request, required: ApiTokenScope): Promise<ApiAuthResult> {
  const header = request.headers.get("authorization") ?? "";
  const match = /^Bearer\s+(.+)$/i.exec(header.trim());
  if (!match) {
    return fail("Missing API token", "token_missing", 401);
  }
  const record = await findApiTokenByHash(hashApiToken(match[1]!.trim()));
  if (!record) {
    return fail("Invalid API token", "token_invalid", 401);
  }
  if (record.revokedAt) {
    return fail("API token revoked", "token_revoked", 401);
  }
  if (required === "write" && record.scope !== "write") {
    return fail("API token scope is read-only", "forbidden_scope", 403);
  }
  // Stamp last use at most once a minute (best-effort, never blocks the call).
  try {
    const last = record.lastUsedAt ? Date.parse(`${record.lastUsedAt.replace(" ", "T")}Z`) : NaN;
    if (Number.isNaN(last) || Date.now() - last > 60_000) {
      void touchApiToken(record.id, formatDbTimestamp(new Date())).catch(() => undefined);
    }
  } catch {
    /* usage stamp is best-effort */
  }
  return { ok: true, tokenId: record.id, name: record.name, scope: record.scope };
}

/** Route guard: returns a JSON error Response to throw/return, or null when allowed. */
export async function requireApiToken(request: Request, required: ApiTokenScope): Promise<Response | null> {
  const auth = await authenticateApiToken(request, required);
  return auth.ok ? null : auth.response;
}
