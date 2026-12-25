import type { APIRoute } from "astro";
import { setConfig } from "@/db";
import { hasLocalAccount, createLocalAccount } from "@/db/local-account";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { createAdminSession } from "@/shared/auth";
import { sessionCookieHeader } from "@/shared/session-cookie";
import { json } from "@/shared/giltza";
import {
  getEffectiveConfig,
  computeSetupStatus,
  validateSetupInput,
  probeHa,
  type SetupValues,
  type EffectiveConfig,
} from "@/shared/setup";

async function localAccountSet(): Promise<boolean> {
  return hasLocalAccount().catch(() => false);
}

async function statusFor(eff: EffectiveConfig) {
  return computeSetupStatus({ ...eff, localAccount: await localAccountSet() });
}

async function values(): Promise<{ complete: boolean; missing: string[]; values: SetupValues }> {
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
      haUrl: eff.haUrl,
      haTokenSet: !!eff.haToken,
      externalUrl: eff.externalUrl,
      trustedProxies: eff.trustedProxies,
      suggestedProxy,
      managedByAddon: eff.managedByAddon,
      localAccountSet: await localAccountSet(),
    },
  };
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  // Fresh installs must be able to read the (non-secret) setup state to show
  // the first-run wizard; completed installs require an admin.
  const eff = await getEffectiveConfig();
  const status = await statusFor(eff);
  if (status.complete && !(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  return json(await values());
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

  // Fresh standalone install (no HA config anywhere, no local account):
  // the first-run wizard is the ONLY place HA URL+token are asked, so this
  // PUT may arrive with no session at all — but only while it also creates
  // the local administrator account in the same save (dryRun probes aside).
  // Every later save (Ajustes, legacy migration) still requires a session.
  const freshStandalone = !eff.managedByAddon && !localSet && !eff.haUrl && !eff.haToken;
  const unauthenticatedFresh = freshStandalone && !fromHa && !adminId;
  if (!fromHa && !adminId && !unauthenticatedFresh) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  if (unauthenticatedFresh && !dryRun && (value.localUsername === undefined || value.localPassword === undefined)) {
    return json(
      {
        error: "A local administrator account is required to finish setup",
        code: "invalid_body",
        field: "localUsername",
      },
      400,
    );
  }
  if (localSet && value.localUsername !== undefined) {
    return json(
      { error: "A local administrator account already exists", code: "account_exists", field: "localUsername" },
      400,
    );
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
      localAccount: localSet || value.localUsername !== undefined,
    };
    const status = computeSetupStatus(candidate);
    return json({ complete: status.complete, missing: status.missing, haVersion });
  }

  // ── Save (only reached when every validation + probe passed) ──
  // Local account first: if its creation fails (race on the unique
  // username) no HA config is persisted half-way.
  let localAccountCreated = false;
  if (value.localUsername !== undefined && value.localPassword !== undefined) {
    try {
      await createLocalAccount(value.localUsername, value.localPassword);
      localAccountCreated = true;
    } catch (e) {
      const err = e as Error & { code?: string; field?: string };
      return json(
        { error: err.message || "Could not create the local account", code: err.code ?? "invalid_body", field: err.field ?? "localUsername" },
        err.code === "account_exists" ? 409 : 400,
      );
    }
  }
  if (value.haUrl !== undefined) {
    await setConfig("ha_url", value.haUrl);
  }
  if (value.haToken !== undefined) {
    await setConfig("ha_token", value.haToken);
  }
  if (value.externalUrl !== undefined) {
    await setConfig("external_url", value.externalUrl);
  }
  if (value.trustedProxies !== undefined) {
    await setConfig("trusted_proxies", value.trustedProxies);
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
  const payload = {
    ...after,
    ...(haVersion ? { haVersion } : {}),
    ...(localAccountCreated ? { localAccountCreated: true } : {}),
  };
  // First-run wizard: the session is issued right here so saving HA+account
  // drops the operator straight into the console — no second login, and
  // the HA token is never asked again.
  if (unauthenticatedFresh && localAccountCreated) {
    const session = await createAdminSession();
    return new Response(JSON.stringify(payload), {
      status: 200,
      headers: { "Content-Type": "application/json", "Set-Cookie": sessionCookieHeader(session, request) },
    });
  }
  return json(payload);
};
