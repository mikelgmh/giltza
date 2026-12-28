import { createHash, randomBytes } from "node:crypto";
import { createRemoteJWKSet, jwtVerify } from "jose";

/**
 * Generic OpenID Connect relying-party flow (Authorization Code + PKCE
 * S256) used for Pocket ID sign-in. Pocket ID is the reference provider
 * (`id.example.com`): discovery at `/.well-known/openid-configuration`,
 * authorization at `/authorize`, token/userinfo/JWKS under `/api/oidc/*`,
 * id_tokens signed RS256/PS256/ES256/ES384 — all standard, so any conforming
 * OIDC provider configured in Ajustes works the same way.
 *
 * Identity model: linking. A Pocket ID identity is LINKED to the sole
 * local administrator from Ajustes (which requires an admin session +
 * current-password step-up at link initiation). Only the linked `sub`
 * may then sign in via OIDC; the linked email is display-only. The
 * local username/password always stays as a fallback.
 *
 * In-flight login ceremonies (state/nonce/code_verifier) live in process
 * memory like the WebAuthn challenges: single-process deployment, a
 * restart only invalidates ceremonies already in progress.
 */

export interface OidcRelyingPartyConfig {
  enabled: boolean;
  issuerUrl: string;
  clientId: string;
  clientSecret: string;
  linkedSub: string;
  linkedEmail: string;
}

export interface OidcDiscovery {
  issuer: string;
  authorizationEndpoint: string;
  tokenEndpoint: string;
  userinfoEndpoint: string;
  jwksUri: string;
}

export interface OidcIdentity {
  sub: string;
  email: string;
}

/** Pure: true when every value needed to run the flow is present. */
export function isOidcConfigComplete(cfg: {
  enabled?: boolean;
  issuerUrl?: string;
  clientId?: string;
  clientSecret?: string;
}): boolean {
  return (
    cfg?.enabled === true &&
    !!(cfg.issuerUrl ?? "").trim() &&
    !!(cfg.clientId ?? "").trim() &&
    !!(cfg.clientSecret ?? "").trim()
  );
}

/** Pure: only the LINKED Pocket ID identity may sign in — never just "anyone Pocket ID authenticated". */
export function isOidcLoginAllowed(cfg: OidcRelyingPartyConfig, identity: Pick<OidcIdentity, "sub">): boolean {
  if (!cfg.enabled || !cfg.linkedSub) return false;
  return identity.sub === cfg.linkedSub;
}

/**
 * Pure: normalize a configured issuer. Operators copy either the issuer
 * (`https://id.example.com`) or Pocket ID's Discovery URL
 * (`https://id.example.com/.well-known/openid-configuration`) — accept both.
 */
export function normalizeOidcIssuer(raw: string | null | undefined): string {
  let value = (raw ?? "").trim().replace(/\/+$/, "");
  value = value.replace(/\/\.well-known\/openid-configuration$/, "");
  return value;
}

export function oidcDiscoveryUrl(issuerUrl: string): string {
  return `${normalizeOidcIssuer(issuerUrl)}/.well-known/openid-configuration`;
}

/** Absolute callback URL the provider must redirect to (registered in Pocket ID). */
export function deriveOidcRedirectUri(externalUrl: string | null | undefined, requestUrl?: string): string | null {
  const configured = (externalUrl ?? "").trim().replace(/\/+$/, "");
  let base = configured;
  if (!base && requestUrl) {
    try {
      base = new URL(requestUrl).origin;
    } catch {
      return null;
    }
  }
  if (!base) return null;
  return `${base}/api/giltza/auth/oidc/callback`;
}

function base64Url(bytes: Uint8Array): string {
  return Buffer.from(bytes).toString("base64url");
}

export function createPkcePair(): { verifier: string; challenge: string } {
  const verifier = base64Url(randomBytes(32));
  const challenge = base64Url(createHash("sha256").update(verifier).digest());
  return { verifier, challenge };
}

export function randomOidcToken(byteLength = 32): string {
  return base64Url(randomBytes(byteLength));
}

// ── Discovery / authorize URL ──

type FetchFn = typeof fetch;

export async function fetchOidcDiscovery(
  issuerUrl: string,
  fetchFn: FetchFn = fetch,
): Promise<OidcDiscovery> {
  const issuer = normalizeOidcIssuer(issuerUrl);
  let res: Response;
  try {
    res = await fetchFn(oidcDiscoveryUrl(issuer), {
      headers: { Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error(`OIDC discovery unreachable: ${(e as Error)?.message || e}`);
  }
  if (!res.ok) throw new Error(`OIDC discovery failed (HTTP ${res.status})`);
  const doc = (await res.json()) as Record<string, unknown>;
  const str = (k: string) => (typeof doc[k] === "string" ? (doc[k] as string) : "");
  const discoveredIssuer = normalizeOidcIssuer(str("issuer"));
  if (!discoveredIssuer || discoveredIssuer !== issuer) {
    throw new Error("OIDC discovery issuer does not match the configured issuer");
  }
  const discovery: OidcDiscovery = {
    issuer: discoveredIssuer,
    authorizationEndpoint: str("authorization_endpoint"),
    tokenEndpoint: str("token_endpoint"),
    userinfoEndpoint: str("userinfo_endpoint"),
    jwksUri: str("jwks_uri"),
  };
  if (!discovery.authorizationEndpoint || !discovery.tokenEndpoint || !discovery.userinfoEndpoint || !discovery.jwksUri) {
    throw new Error("OIDC discovery document is missing required endpoints");
  }
  return discovery;
}

export function buildAuthorizeUrl(args: {
  discovery: OidcDiscovery;
  clientId: string;
  redirectUri: string;
  state: string;
  nonce: string;
  codeChallenge: string;
  promptLogin?: boolean;
}): string {
  const url = new URL(args.discovery.authorizationEndpoint);
  url.searchParams.set("response_type", "code");
  url.searchParams.set("client_id", args.clientId);
  url.searchParams.set("redirect_uri", args.redirectUri);
  url.searchParams.set("scope", "openid profile email groups");
  url.searchParams.set("state", args.state);
  url.searchParams.set("nonce", args.nonce);
  url.searchParams.set("code_challenge", args.codeChallenge);
  url.searchParams.set("code_challenge_method", "S256");
  if (args.promptLogin) url.searchParams.set("prompt", "login");
  return url.toString();
}

// ── In-flight ceremony store (single-use, 10 min TTL) ──

const STATE_TTL_MS = 10 * 60_000;

export type OidcIntent = "login" | "link";

export interface OidcStateRecord {
  nonce: string;
  codeVerifier: string;
  redirectUri: string;
  intent: OidcIntent;
  expiresAt: number;
}

const states = new Map<string, OidcStateRecord>();

function pruneStates(now = Date.now()): void {
  for (const [key, rec] of states) {
    if (rec.expiresAt <= now) states.delete(key);
  }
}

export function putOidcState(state: string, rec: Omit<OidcStateRecord, "expiresAt">): void {
  pruneStates();
  states.set(state, { ...rec, expiresAt: Date.now() + STATE_TTL_MS });
}

/** Consume a state: returned at most once, even when the flow later fails. */
export function takeOidcState(state: string): OidcStateRecord | null {
  const rec = states.get(state) ?? null;
  states.delete(state);
  if (!rec || rec.expiresAt <= Date.now()) return null;
  return rec;
}

/** Test hook. */
export function resetOidcStates(): void {
  states.clear();
}

// ── Token exchange + ID token verification + userinfo ──

export async function exchangeOidcCode(args: {
  discovery: OidcDiscovery;
  clientId: string;
  clientSecret: string;
  code: string;
  redirectUri: string;
  codeVerifier: string;
  fetchFn?: FetchFn;
}): Promise<{ accessToken: string; idToken: string }> {
  const fetchFn = args.fetchFn ?? fetch;
  const body = new URLSearchParams({
    grant_type: "authorization_code",
    code: args.code,
    redirect_uri: args.redirectUri,
    code_verifier: args.codeVerifier,
  });
  const basic = Buffer.from(`${args.clientId}:${args.clientSecret}`).toString("base64");
  let res: Response;
  try {
    res = await fetchFn(args.discovery.tokenEndpoint, {
      method: "POST",
      headers: {
        "Content-Type": "application/x-www-form-urlencoded",
        Accept: "application/json",
        Authorization: `Basic ${basic}`,
      },
      body,
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error(`OIDC token exchange unreachable: ${(e as Error)?.message || e}`);
  }
  if (!res.ok) throw new Error(`OIDC token exchange failed (HTTP ${res.status})`);
  const data = (await res.json()) as Record<string, unknown>;
  const accessToken = typeof data.access_token === "string" ? data.access_token : "";
  const idToken = typeof data.id_token === "string" ? data.id_token : "";
  if (!accessToken || !idToken) throw new Error("OIDC token response is missing tokens");
  return { accessToken, idToken };
}

export async function verifyOidcIdToken(args: {
  discovery: OidcDiscovery;
  idToken: string;
  clientId: string;
  nonce: string;
  fetchFn?: FetchFn;
}): Promise<OidcIdentity> {
  const fetchFn = args.fetchFn ?? fetch;
  const jwks = createRemoteJWKSet(new URL(args.discovery.jwksUri), {
    // Adapt the injectable fetch (tests) to jose's fetcher shape.
    fetcher: (url: unknown, options?: unknown) =>
      fetchFn(url as string, options as RequestInit) as Promise<Response>,
  });
  let payload: Record<string, unknown>;
  try {
    const verified = await jwtVerify(args.idToken, jwks, {
      issuer: args.discovery.issuer,
      audience: args.clientId,
    });
    payload = verified.payload as Record<string, unknown>;
  } catch (e) {
    throw new Error(`OIDC ID token verification failed: ${(e as Error)?.message || e}`);
  }
  if (payload.nonce !== args.nonce) throw new Error("OIDC ID token nonce mismatch");
  const sub = typeof payload.sub === "string" ? payload.sub : "";
  if (!sub) throw new Error("OIDC ID token has no subject");
  return { sub, email: typeof payload.email === "string" ? payload.email : "" };
}

export async function fetchOidcUserInfo(args: {
  discovery: OidcDiscovery;
  accessToken: string;
  fetchFn?: FetchFn;
}): Promise<OidcIdentity> {
  const fetchFn = args.fetchFn ?? fetch;
  let res: Response;
  try {
    res = await fetchFn(args.discovery.userinfoEndpoint, {
      headers: { Authorization: `Bearer ${args.accessToken}`, Accept: "application/json" },
      signal: AbortSignal.timeout(10_000),
    });
  } catch (e) {
    throw new Error(`OIDC userinfo unreachable: ${(e as Error)?.message || e}`);
  }
  if (!res.ok) throw new Error(`OIDC userinfo failed (HTTP ${res.status})`);
  const data = (await res.json()) as Record<string, unknown>;
  const sub = typeof data.sub === "string" ? data.sub : "";
  if (!sub) throw new Error("OIDC userinfo has no subject");
  return { sub, email: typeof data.email === "string" ? data.email : "" };
}

/**
 * Full callback verification: code → tokens (PKCE + client secret),
 * ID token signature/iss/aud/exp/nonce, then userinfo cross-checked
 * against the ID token subject. Any failure throws (callers answer
 * with a generic redirect — details only reach the server log).
 */
export async function authenticateOidcCallback(args: {
  cfg: OidcRelyingPartyConfig;
  discovery: OidcDiscovery;
  code: string;
  record: OidcStateRecord;
  fetchFn?: FetchFn;
}): Promise<OidcIdentity> {
  const tokens = await exchangeOidcCode({
    discovery: args.discovery,
    clientId: args.cfg.clientId,
    clientSecret: args.cfg.clientSecret,
    code: args.code,
    redirectUri: args.record.redirectUri,
    codeVerifier: args.record.codeVerifier,
    fetchFn: args.fetchFn,
  });
  const fromIdToken = await verifyOidcIdToken({
    discovery: args.discovery,
    idToken: tokens.idToken,
    clientId: args.cfg.clientId,
    nonce: args.record.nonce,
    fetchFn: args.fetchFn,
  });
  const fromUserInfo = await fetchOidcUserInfo({
    discovery: args.discovery,
    accessToken: tokens.accessToken,
    fetchFn: args.fetchFn,
  });
  if (fromUserInfo.sub !== fromIdToken.sub) {
    throw new Error("OIDC userinfo subject does not match the ID token");
  }
  return {
    sub: fromIdToken.sub,
    email: fromUserInfo.email || fromIdToken.email,
  };
}
