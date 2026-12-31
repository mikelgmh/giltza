import type { APIRoute } from "astro";
import { setConfig } from "@/db";
import { hasLocalAccount } from "@/db/local-account";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import {
  getEffectiveConfig,
  computeSetupStatus,
  validateSetupInput,
  probeHa,
  type SetupValues,
  type EffectiveConfig,
} from "@/shared/setup";
import { invalidateEffectiveHttpsCache } from "@/shared/security-headers";
import { getPublicSmtpSettings, saveSmtpSettings, EMPTY_SMTP_SETTINGS, toPublicSmtpSettings } from "@/shared/email-settings";

async function localAccountSet(): Promise<boolean> {
  return hasLocalAccount().catch(() => false);
}

// M2: on a virgin install wizard step 1 is necessarily unauthenticated, so
// exposing the port before setup completes lets whoever arrives first
// claim the administrator account. Warn loudly (once per public URL) in
// the server log while that window is open — without changing the
// virgin-install model itself.
const warnedIncompletePublicUrls = new Set<string>();
function warnIfIncompleteWithPublicUrl(complete: boolean, externalUrl: string): void {
  if (complete || !externalUrl || warnedIncompletePublicUrls.has(externalUrl)) return;
  warnedIncompletePublicUrls.add(externalUrl);
  console.warn(
    `[setup] WARNING: setup is incomplete while a public URL is configured (${externalUrl}). ` +
      `Complete the first-run wizard (local administrator account, then Home Assistant) before ` +
      `exposing this port through a proxy or tunnel — anyone who can reach it first could claim the account.`,
  );
}

async function statusFor(eff: EffectiveConfig) {
  return computeSetupStatus({ ...eff, localAccount: await localAccountSet() });
}

async function values(redacted = false): Promise<{ complete: boolean; missing: string[]; values: SetupValues }> {
  const eff = await getEffectiveConfig();
  const status = await statusFor(eff);
  // Suggestion only (never auto-trusted): dynamic import avoids a
  // module-level cycle with `@/shared/giltza`.
  let suggestedProxy: string | null = null;
  try {
    suggestedProxy = (await import("@/shared/giltza")).getSuggestedProxy();
  } catch {
    /* best effort: the field just stays null. */
  }
  return {
    complete: status.complete,
    missing: status.missing,
    values: {
      // Anonymous callers (setup incomplete: the public wizard bootstrap)
      // get the minimum the wizard needs to render — never the configured
      // HA URL, public URL or trusted-proxy list. Authenticated admins
      // (Ajustes, wizard after step 1) always see the full values.
      haUrl: redacted ? "" : eff.haUrl,
      haTokenSet: !!eff.haToken,
      externalUrl: redacted ? "" : eff.externalUrl,
      trustedProxies: redacted ? "" : eff.trustedProxies,
      suggestedProxy,
      managedByAddon: eff.managedByAddon,
      localAccountSet: await localAccountSet(),
      oidcEnabled: redacted ? false : eff.oidcEnabled,
      oidcIssuerUrl: redacted ? "" : eff.oidcIssuerUrl,
      oidcClientId: redacted ? "" : eff.oidcClientId,
      oidcClientSecretSet: redacted ? false : !!eff.oidcClientSecret,
      oidcLinked: redacted ? false : !!eff.oidcLinkedSub,
      oidcLinkedEmail: redacted ? "" : eff.oidcLinkedEmail,
      adminTheme: eff.adminTheme,
      smtp: redacted ? toPublicSmtpSettings(EMPTY_SMTP_SETTINGS) : await getPublicSmtpSettings(),
    },
  };
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  // Fresh installs must be able to read the (redacted) setup state to show
  // the first-run wizard; completed installs require an admin.
  const eff = await getEffectiveConfig();
  const status = await statusFor(eff);
  warnIfIncompleteWithPublicUrl(status.complete, eff.externalUrl);
  const authed = (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
  if (status.complete && !authed) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  return json(await values(!authed));
};

export const PUT: APIRoute = async ({ request, cookies, clientAddress }) => {
  let body: any;
  try {
    body = await request.json();
  } catch {
    return json({ error: "Invalid JSON body", code: "invalid_body" }, 400);
  }
  const dryRun = body?.dryRun === true;

  const parsed = validateSetupInput(body);
  if (!parsed.ok) {
    const first = parsed.errors[0];
    return json(
      { error: first?.message ?? "Invalid body", code: "invalid_body", field: first?.field ?? "", detail: parsed.errors },
      400,
    );
  }
  const value = parsed.value;

  const eff = await getEffectiveConfig();
  const fromHa = await isFromHa(request, clientAddress);
  const adminId = fromHa ? "ingress" : await getAdminUserId(request, cookies, clientAddress);
  const localSet = await localAccountSet();

  // Every setup save requires an admin identity: ingress in add-on mode,
  // or the local session in standalone. On a fresh install that local
  // session comes from wizard step 1 (POST /auth/create-local-account);
  // the HA step (this PUT) never runs unauthenticated.
  if (!fromHa && !adminId) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  // The local account is created ONLY by step 1
  // (POST /auth/create-local-account), never as a side effect of this
  // HA/config save — keeping a second creation path here would duplicate
  // the authorization rules and the ordering.
  if (value.localUsername !== undefined || value.localPassword !== undefined) {
    return json(
      {
        error: "Create the local administrator account in step 1 before saving the Home Assistant configuration",
        code: "invalid_body",
        field: "localUsername",
      },
      400,
    );
  }

  // ── OIDC completeness: enabling Pocket ID requires the full trio
  // (issuer + client id + secret) after merging with what's stored.
  // Linking a Pocket ID identity is a separate step (dedicated endpoint).
  {
    const candEnabled = value.oidcEnabled ?? eff.oidcEnabled;
    const candIssuer = value.oidcIssuerUrl ?? eff.oidcIssuerUrl;
    const candClientId = value.oidcClientId ?? eff.oidcClientId;
    const candSecret = value.oidcClientSecret ?? eff.oidcClientSecret;
    if (candEnabled && (!candIssuer || !candClientId || !candSecret)) {
      const field = !candIssuer ? "oidcIssuerUrl" : !candClientId ? "oidcClientId" : "oidcClientSecret";
      return json(
        {
          error: "To enable Pocket ID sign-in, set the issuer URL, client ID and client secret",
          code: "invalid_body",
          field,
        },
        400,
      );
    }
  }

  // ── Probes (before saving anything: all-or-nothing) ──
  let haVersion: string | undefined;
  if (value.haUrl !== undefined || value.haToken !== undefined) {
    const url = value.haUrl ?? eff.haUrl;
    const token = value.haToken ?? eff.haToken;
    if (!url || !token) {
      return json(
        { error: "haUrl and haToken are both required to test the connection", code: "invalid_body", field: "haUrl" },
        400,
      );
    }
    const probe = await probeHa(url, token);
    if (!probe.ok) {
      return json({ error: probe.error, code: "invalid_body", field: "haUrl" }, 400);
    }
    haVersion = probe.version;
  }

  if (dryRun) {
    const candidate = {
      haUrl: value.haUrl ?? eff.haUrl,
      haToken: value.haToken ?? eff.haToken,
      managedByAddon: eff.managedByAddon,
      externalUrl: value.externalUrl ?? eff.externalUrl,
      setupSeen: eff.setupSeen,
      localAccount: localSet,
    };
    const status = computeSetupStatus(candidate);
    return json({ complete: status.complete, missing: status.missing, haVersion });
  }

  // ── Save (only reached when every validation + probe passed) ──
  if (value.haUrl !== undefined) {
    await setConfig("ha_url", value.haUrl);
  }
  if (value.haToken !== undefined) {
    await setConfig("ha_token", value.haToken);
  }
  if (value.externalUrl !== undefined) {
    await setConfig("external_url", value.externalUrl);
    // T13: the middleware HSTS decision follows the effective URL and is
    // cached for 60s — drop the cache so this save applies immediately.
    invalidateEffectiveHttpsCache();
  }
  if (value.trustedProxies !== undefined) {
    await setConfig("trusted_proxies", value.trustedProxies);
  }
  if (value.oidcEnabled !== undefined) {
    await setConfig("oidc_enabled", value.oidcEnabled ? "1" : "0");
  }
  if (value.oidcIssuerUrl !== undefined) {
    await setConfig("oidc_issuer_url", value.oidcIssuerUrl);
  }
  if (value.oidcClientId !== undefined) {
    await setConfig("oidc_client_id", value.oidcClientId);
  }
  if (value.oidcClientSecret !== undefined) {
    await setConfig("oidc_client_secret", value.oidcClientSecret);
  }
  if (value.adminTheme !== undefined) {
    await setConfig("admin_theme", value.adminTheme);
  }
  if (value.smtp !== undefined) {
    // SMTP password is write-only: saveSmtpSettings keeps the stored one
    // when the patch carries an empty/absent password.
    await saveSmtpSettings(value.smtp);
  }
  // Any successful save (wizard or Ajustes, even with an empty URL) counts
  // as "operator went through setup": the first-run wizard won't nag again.
  await setConfig("setup_seen", "1");

  // Trusted proxies apply instantly (no restart): refresh the in-memory set.
  try {
    const { refreshTrustedProxies } = await import("@/shared/giltza");
    await refreshTrustedProxies();
  } catch {
    /* best effort: next request lazy-loads it. */
  }

  const after = await values();
  return json({ ...after, ...(haVersion ? { haVersion } : {}) });
};
