import { createHash, timingSafeEqual } from "node:crypto";

/**
 * One-time enrollment setup token for the first local administrator
 * account (T1).
 *
 * Legacy installs (complete HA config) and already-authenticated callers
 * never need it: they prove HA ownership via a full or migration session.
 * A virgin install, however, has nothing to authenticate with yet, so the
 * unauthenticated wizard step is only accepted from a trusted local peer
 * (loopback socket / HA ingress — see `create-local-account.ts`) OR with
 * this token. The operator sets it via the environment before first boot
 * (`SETUP_TOKEN`, alias `GILTZA_SETUP_TOKEN`; generate with
 * `openssl rand -hex 32`, see `.env.example`) and either types it into
 * the wizard account step or sends it as the `X-Setup-Token` header /
 * `setupToken` body field. It is only ever consulted while NO local
 * account exists, i.e. it is inherently one-time: after step 1 every
 * creation attempt is refused 409 regardless of the token.
 *
 * Pure module (env is read live on each call so tests/operators can
 * rotate it without a restart): safe to import from endpoints and tests.
 */

export const SETUP_TOKEN_ENV_VARS = ["SETUP_TOKEN", "GILTZA_SETUP_TOKEN"] as const;
export const SETUP_TOKEN_HEADER = "x-setup-token";

/** Configured enrollment token from the environment ("" when unset). */
export function getConfiguredSetupToken(env: NodeJS.ProcessEnv = process.env): string {
  for (const name of SETUP_TOKEN_ENV_VARS) {
    const v = (env[name] ?? "").trim();
    if (v) return v;
  }
  return "";
}

function hashEqual(a: string, b: string): boolean {
  // Hash both sides first so timingSafeEqual never leaks length via a
  // length check (and never throws on mismatched lengths).
  const ha = createHash("sha256").update(a).digest();
  const hb = createHash("sha256").update(b).digest();
  return timingSafeEqual(ha, hb);
}

/**
 * Timing-safe check of a presented token against the configured one.
 * Fail-closed: no configured token, or a blank presentation, never matches.
 */
export function isValidSetupToken(
  presented: string | null | undefined,
  configured: string | null | undefined = getConfiguredSetupToken(),
): boolean {
  const p = (presented ?? "").trim();
  const c = (configured ?? "").trim();
  if (!p || !c) return false;
  return hashEqual(p, c);
}

/** Token presented by a request: `X-Setup-Token` header wins, then the
 *  JSON body field (`setupToken`, or `setup_token` for snake-case clients). */
export function presentedSetupToken(request: Request, body: unknown): string {
  const header = (request.headers.get(SETUP_TOKEN_HEADER) ?? "").trim();
  if (header) return header;
  if (body && typeof body === "object") {
    const b = body as Record<string, unknown>;
    const v = typeof b.setupToken === "string" ? b.setupToken : typeof b.setup_token === "string" ? b.setup_token : "";
    return v.trim();
  }
  return "";
}
