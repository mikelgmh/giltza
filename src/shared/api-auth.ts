import {
  findApiTokenByHash,
  formatDbTimestamp,
  getApiTokenEpoch,
  hashApiToken,
  isApiTokenExpired,
  touchApiToken,
  type ApiTokenScope,
} from "@/db/api-tokens";
import { ensureTrustedProxies, getClientIp, json } from "@/shared/giltza";
import { apiTokenAuthIpRateLimiter, apiTokenRequestRateLimiter } from "@/shared/rate-limit";

/**
 * Bearer-token authentication for the programmatic `/api/v1/*` surface and
 * the MCP endpoint. Tokens are created/revoked from the admin console
 * (session-authenticated `/api/giltza/tokens`); this guard is the only door
 * for external callers such as the Home Assistant integration.
 *
 * Phase 3 scope model — capabilities, NOT a hierarchy:
 * - `read` capability: `read` and `write` tokens (write implies read).
 * - `write` capability: `write` tokens only (mutations, never approvals).
 * - `approve` capability: `approve` tokens only (open-request listing with
 *   the write-level view + approve/deny on a single request). An `approve`
 *   token therefore gets 403 on every generic read/write endpoint.
 * `authenticateApiToken(request, required)` maps a required capability to
 * its allowed scopes; `authenticateApiTokenForScopes` takes the explicit
 * set (used by surfaces every scope may touch, e.g. listing).
 *
 * T16: expired tokens are rejected (`token_expired`; legacy rows without
 * expiry keep working), tokens minted before the last admin password
 * change are rejected (`token_epoch_mismatch`), and both surfaces are
 * rate limited (per-IP auth failures + per-token requests -> 429
 * `rate_limited`, the shape the login routes already use).
 */

export interface ApiAuthOk {
  ok: true;
  tokenId: number;
  name: string;
  scope: ApiTokenScope;
}

export type ApiAuthResult = ApiAuthOk | { ok: false; response: Response };

function fail(error: string, code: string, status: number, retryAfter?: number): ApiAuthResult {
  const body: Record<string, unknown> = { error, code };
  if (retryAfter !== undefined) body.retryAfter = retryAfter;
  return { ok: false, response: json(body, status) };
}

/** Allowed token scopes for a required capability (see header comment). */
export function scopesForCapability(required: ApiTokenScope): readonly ApiTokenScope[] {
  if (required === "write") return ["write"];
  if (required === "approve") return ["approve"];
  return ["read", "write"];
}

export async function authenticateApiToken(
  request: Request,
  required: ApiTokenScope,
  clientAddress?: string,
): Promise<ApiAuthResult> {
  return authenticateApiTokenForScopes(request, scopesForCapability(required), clientAddress);
}

export async function authenticateApiTokenForScopes(
  request: Request,
  allowedScopes: readonly ApiTokenScope[],
  clientAddress?: string,
): Promise<ApiAuthResult> {
  // Per-IP auth-failure brake (same pattern as login: check first, reset on
  // success). `clientAddress` is the socket peer when the caller provides
  // it; otherwise getClientIp falls back to trusted forwarded headers.
  await ensureTrustedProxies().catch(() => {});
  const ip = getClientIp(request, clientAddress);
  const authKey = `api-token-auth:${ip}`;
  const gate = apiTokenAuthIpRateLimiter.check(authKey);
  if (!gate.allowed) {
    return fail("Too many attempts. Try again later.", "rate_limited", 429, gate.retryAfter);
  }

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
  if (isApiTokenExpired(record)) {
    return fail("API token expired", "token_expired", 401);
  }
  if (record.tokenEpoch !== (await getApiTokenEpoch())) {
    return fail("API token no longer valid (administrator password changed)", "token_epoch_mismatch", 401);
  }
  if (!allowedScopes.includes(record.scope)) {
    return fail("API token scope does not allow this operation", "forbidden_scope", 403);
  }

  // The token authenticated: failures on this IP stop counting, and the
  // request now counts against the per-token budget.
  apiTokenAuthIpRateLimiter.reset(authKey);
  const tokenGate = apiTokenRequestRateLimiter.check(`token:${record.id}`);
  if (!tokenGate.allowed) {
    return fail("Too many attempts. Try again later.", "rate_limited", 429, tokenGate.retryAfter);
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
export async function requireApiToken(
  request: Request,
  required: ApiTokenScope,
  clientAddress?: string,
): Promise<Response | null> {
  const auth = await authenticateApiToken(request, required, clientAddress);
  return auth.ok ? null : auth.response;
}
