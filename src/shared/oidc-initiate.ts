import { getEffectiveConfig, toOidcRelyingPartyConfig } from "./setup";
import {
  buildAuthorizeUrl,
  createPkcePair,
  deriveOidcRedirectUri,
  fetchOidcDiscovery,
  isOidcConfigComplete,
  putOidcState,
  randomOidcToken,
  type OidcIntent,
} from "./oidc";

export class OidcFlowError extends Error {
  code: string;
  constructor(code: string, message: string) {
    super(message);
    this.code = code;
  }
}

/**
 * Start an OIDC authorization-code ceremony (login or link): loads the
 * effective config, discovers the provider endpoints, mints single-use
 * state/nonce/PKCE material into the in-memory store, and returns the
 * provider authorize URL to redirect the browser to.
 */
export async function startOidcFlow(request: Request, intent: OidcIntent): Promise<{ authorizeUrl: string }> {
  const eff = await getEffectiveConfig();
  const cfg = toOidcRelyingPartyConfig(eff);
  if (!isOidcConfigComplete(cfg)) {
    throw new OidcFlowError("oidc_not_configured", "Pocket ID sign-in is not configured");
  }
  const redirectUri = deriveOidcRedirectUri(eff.externalUrl, request.url);
  if (!redirectUri) {
    throw new OidcFlowError("oidc_not_configured", "No public URL available to derive the OIDC callback");
  }
  let discovery;
  try {
    discovery = await fetchOidcDiscovery(cfg.issuerUrl);
  } catch (e) {
    throw new OidcFlowError("oidc_unreachable", (e as Error)?.message || "OIDC provider unreachable");
  }
  const state = randomOidcToken(32);
  const nonce = randomOidcToken(32);
  const pkce = createPkcePair();
  putOidcState(state, {
    nonce,
    codeVerifier: pkce.verifier,
    redirectUri,
    intent,
  });
  const authorizeUrl = buildAuthorizeUrl({
    discovery,
    clientId: cfg.clientId,
    redirectUri,
    state,
    nonce,
    codeChallenge: pkce.challenge,
    promptLogin: intent === "link",
  });
  return { authorizeUrl };
}
