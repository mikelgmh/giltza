import type { APIRoute } from "astro";
import { setConfig } from "@/db";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import {
  getEffectiveConfig,
  computeSetupStatus,
  validateSetupInput,
  probeHa,
  type SetupValues,
} from "@/shared/setup";

async function values(): Promise<{ complete: boolean; missing: string[]; values: SetupValues }> {
  const eff = await getEffectiveConfig();
  const status = computeSetupStatus(eff);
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
    },
  };
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  // Fresh installs must be able to read the (non-secret) setup state to show
  // the first-run wizard; completed installs require an admin.
  const eff = await getEffectiveConfig();
  const status = computeSetupStatus(eff);
  if (status.complete && !(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  return json(await values());
};

export const PUT: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await isFromHa(request, clientAddress)) && !(await getAdminUserId(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }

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
  return json({ ...after, ...(haVersion ? { haVersion } : {}) });
};
