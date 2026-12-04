import type { APIRoute } from "astro";
import { setConfig, ensureAdminUser } from "@/db";
import { IS_ADDON } from "@/env";
import { isFromHa, getAdminUserId } from "@/shared/admin-auth";
import { json } from "@/shared/giltza";
import {
  getEffectiveConfig,
  computeSetupStatus,
  validateSetupInput,
  probeBotToken,
  probeHa,
  type SetupValues,
} from "@/shared/setup";

async function requireAdmin(
  request: Request,
  cookies: { get: (name: string) => { value: string } | undefined },
  clientAddress?: string,
): Promise<boolean> {
  return (await isFromHa(request, clientAddress)) || !!(await getAdminUserId(request, cookies, clientAddress));
}

async function values(): Promise<{ complete: boolean; missing: string[]; values: SetupValues }> {
  const eff = await getEffectiveConfig();
  const status = computeSetupStatus(eff);
  return {
    complete: status.complete,
    missing: status.missing,
    values: {
      botTokenSet: !!eff.botToken,
      telegramEnabled: eff.telegramEnabled,
      adminId: eff.adminId ? String(eff.adminId) : "",
      haUrl: eff.haUrl,
      haTokenSet: !!eff.haToken,
      externalUrl: eff.externalUrl,
      managedByAddon: eff.managedByAddon,
    },
  };
}

export const GET: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
    return json({ error: "Forbidden", code: "forbidden" }, 403);
  }
  return json(await values());
};

export const PUT: APIRoute = async ({ request, cookies, clientAddress }) => {
  if (!(await requireAdmin(request, cookies, clientAddress))) {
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

  // Contradictory: skipping Telegram while sending a token.
  if (value.telegramEnabled === false && value.botToken !== undefined) {
    return json(
      { error: "botToken provided while Telegram is disabled", code: "invalid_body", field: "botToken" },
      400,
    );
  }

  const skipping = value.telegramEnabled === false;
  const eff = await getEffectiveConfig();

  // ── Probes (before saving anything: all-or-nothing) ──
  let botUsername: string | undefined;
  if (value.botToken !== undefined && !skipping) {
    const probe = await probeBotToken(value.botToken);
    if (!probe.ok) {
      return json({ error: probe.error, code: "invalid_body", field: "botToken" }, 400);
    }
    botUsername = probe.username;
  }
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
      adminId: value.adminId ?? eff.adminId,
      haUrl: value.haUrl ?? eff.haUrl,
      haToken: value.haToken ?? eff.haToken,
      managedByAddon: eff.managedByAddon,
    };
    const status = computeSetupStatus(candidate);
    return json({ complete: status.complete, missing: status.missing, botUsername, haVersion, restartNeeded: false });
  }

  // ── Save (only reached when every validation + probe passed) ──
  if (skipping) {
    await setConfig("telegram_enabled", "0");
  } else if (value.botToken !== undefined) {
    await setConfig("bot_token", value.botToken);
    await setConfig("telegram_enabled", "1");
  } else if (value.telegramEnabled === true) {
    await setConfig("telegram_enabled", "1");
  }
  if (value.adminId !== undefined) {
    await setConfig("admin_id", String(value.adminId));
    await ensureAdminUser(value.adminId);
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

  const after = await values();
  return json({ ...after, restartNeeded: true, ...(botUsername ? { botUsername } : {}) });
};
