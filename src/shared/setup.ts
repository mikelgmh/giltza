import { IS_ADDON, explicitEntry } from "@/env";

export type ConfigSource = "env" | "options" | "db" | "none";

export interface ExplicitConfig {
  botToken: string;
  botTokenSource: ConfigSource;
  adminId: string;
  adminIdSource: ConfigSource;
  haUrl: string;
  haUrlSource: ConfigSource;
  haToken: string;
  haTokenSource: ConfigSource;
  externalUrl: string;
  externalUrlSource: ConfigSource;
  /** "1"/"0" when explicitly set via env/options, else "". */
  telegramEnabled: string;
  telegramEnabledSource: ConfigSource;
  managedByAddon: boolean;
}

export interface EffectiveConfig {
  botToken: string;
  /** Telegram bot enabled. The bot starts only when this is true AND a token exists. */
  telegramEnabled: boolean;
  adminId: number | null;
  haUrl: string;
  haToken: string;
  externalUrl: string;
  managedByAddon: boolean;
  sources: Record<"botToken" | "telegramEnabled" | "adminId" | "haUrl" | "haToken" | "externalUrl", ConfigSource>;
}

/** Explicit operator config (env vars / add-on options), as resolved today. */
export function readExplicitConfig(): ExplicitConfig {
  const bot = explicitEntry("BOT_TOKEN", "bot_token");
  const admin = explicitEntry("ADMIN_ID", "admin_id");
  // HA has no options keys today: env vars only (plus the Supervisor default
  // for the URL inside the add-on, applied as an implicit fallback below).
  const haUrl = explicitEntry("HA_URL");
  const haTokenEnv = explicitEntry("HA_TOKEN");
  const supervisor =
    typeof process.env.SUPERVISOR_TOKEN === "string" && process.env.SUPERVISOR_TOKEN
      ? { value: process.env.SUPERVISOR_TOKEN as string, source: "env" as const }
      : { value: "", source: "none" as const };
  const external = explicitEntry("EXTERNAL_URL", "external_url");
  const tg = explicitEntry("TELEGRAM_ENABLED", "telegram_enabled");
  const tgNorm = tg.value.trim().toLowerCase();
  const tgExplicit = tgNorm === "1" || tgNorm === "true" ? "1" : tgNorm === "0" || tgNorm === "false" ? "0" : "";
  return {
    botToken: bot.value,
    botTokenSource: bot.source,
    adminId: admin.value,
    adminIdSource: admin.source,
    haUrl: haUrl.value,
    haUrlSource: haUrl.source,
    haToken: haTokenEnv.value || supervisor.value,
    haTokenSource: haTokenEnv.value ? haTokenEnv.source : supervisor.source,
    externalUrl: external.value.replace(/\/+$/, ""),
    externalUrlSource: external.source,
    telegramEnabled: tgExplicit,
    telegramEnabledSource: tgExplicit ? tg.source : "none",
    managedByAddon: IS_ADDON,
  };
}

/** Parse a Telegram numeric ID; `null` when missing/invalid. */
export function parseAdminId(raw: string | number | null | undefined): number | null {
  if (raw === null || raw === undefined) return null;
  const n = typeof raw === "number" ? raw : parseInt(String(raw).trim(), 10);
  if (!Number.isInteger(n) || n <= 0) return null;
  return n;
}

function pick(explicit: string, db: string | null): { value: string; fromDb: boolean } {
  if (explicit) return { value: explicit, fromDb: false };
  if (db) return { value: db, fromDb: true };
  return { value: "", fromDb: false };
}

/**
 * Effective configuration: explicit operator config (env vars first, then
 * add-on options) wins; the SQLite `config` table fills the gaps.
 */
export async function getEffectiveConfig(
  explicit: ExplicitConfig = readExplicitConfig(),
): Promise<EffectiveConfig> {
  let db: Record<string, string | null> = {};
  try {
    const { getConfig } = await import("@/db/config");
    const [botToken, adminId, haUrl, haToken, externalUrl, telegramEnabled] = await Promise.all([
      getConfig("bot_token"),
      getConfig("admin_id"),
      getConfig("ha_url"),
      getConfig("ha_token"),
      getConfig("external_url"),
      getConfig("telegram_enabled"),
    ]);
    db = { bot_token: botToken, admin_id: adminId, ha_url: haUrl, ha_token: haToken, external_url: externalUrl, telegram_enabled: telegramEnabled };
  } catch {
    db = {};
  }

  const bot = pick(explicit.botToken, db.bot_token ?? null);
  const adminRaw = pick(explicit.adminId, db.admin_id ?? null);
  const haU = pick(explicit.haUrl, db.ha_url ?? null);
  const haT = pick(explicit.haToken, db.ha_token ?? null);
  const extRaw = pick(explicit.externalUrl, db.external_url ?? null);

  // Telegram is optional: an explicit token (or an explicit
  // TELEGRAM_ENABLED=1) enables it; otherwise the DB flag decides,
  // defaulting to enabled so a token added later just works.
  // Skipping the wizard's bot step stores telegram_enabled=0.
  let telegramEnabled: boolean;
  let telegramEnabledSource: ConfigSource;
  if (explicit.telegramEnabled !== "") {
    telegramEnabled = explicit.telegramEnabled === "1";
    telegramEnabledSource = explicit.telegramEnabledSource;
  } else if (bot.value) {
    telegramEnabled = true;
    telegramEnabledSource = bot.fromDb ? "db" : explicit.botTokenSource === "none" ? "none" : explicit.botTokenSource;
  } else if ((db.telegram_enabled ?? null) !== null) {
    telegramEnabled = db.telegram_enabled !== "0";
    telegramEnabledSource = "db";
  } else {
    telegramEnabled = true;
    telegramEnabledSource = "none";
  }

  // Implicit Supervisor defaults (add-on only): internal core URL when the
  // operator configured nothing, mirroring how env.ts resolves HA today.
  let haUrl = haU.value;
  let haUrlSource: ConfigSource = haU.fromDb ? "db" : explicit.haUrlSource === "none" ? "none" : explicit.haUrlSource;
  if (!haUrl && explicit.managedByAddon) {
    haUrl = "http://supervisor/core";
    haUrlSource = "env";
  }
  const haToken = haT.value;
  const haTokenSource: ConfigSource = haT.fromDb ? "db" : explicit.haTokenSource === "none" ? "none" : explicit.haTokenSource;

  const externalUrl = extRaw.value.replace(/\/+$/, "");

  return {
    botToken: bot.value,
    telegramEnabled,
    adminId: parseAdminId(adminRaw.value || null),
    haUrl,
    haToken,
    externalUrl,
    managedByAddon: explicit.managedByAddon,
    sources: {
      botToken: bot.fromDb ? "db" : explicit.botTokenSource === "none" ? "none" : explicit.botTokenSource,
      telegramEnabled: telegramEnabledSource,
      adminId: adminRaw.fromDb ? "db" : explicit.adminIdSource === "none" ? "none" : explicit.adminIdSource,
      haUrl: haUrlSource,
      haToken: haTokenSource,
      externalUrl: extRaw.fromDb ? "db" : explicit.externalUrlSource === "none" ? "none" : explicit.externalUrlSource,
    },
  };
}

export interface SetupStatus {
  complete: boolean;
  missing: string[];
}

/** Shape of GET /api/giltza/setup `values` (never includes secrets). */
export interface SetupValues {
  botTokenSet: boolean;
  telegramEnabled: boolean;
  adminId: string;
  haUrl: string;
  haTokenSet: boolean;
  externalUrl: string;
  managedByAddon: boolean;
}

/**
 * `complete` = valid admin ID (+ HA url/token outside the add-on).
 * The Telegram bot token is OPTIONAL (web-only mode is supported), so it
 * never blocks completion. `botToken` is accepted but ignored.
 */
export function computeSetupStatus(cfg: {
  botToken?: string;
  adminId: number | null;
  haUrl: string;
  haToken: string;
  managedByAddon: boolean;
}): SetupStatus {
  const missing: string[] = [];
  if (!cfg.adminId) missing.push("adminId");
  if (!cfg.managedByAddon) {
    if (!cfg.haUrl) missing.push("haUrl");
    if (!cfg.haToken) missing.push("haToken");
  }
  return { complete: missing.length === 0, missing };
}

// ── Input validation (pure: no I/O, safe to unit-test) ──

export interface SetupInput {
  botToken?: string;
  /** false = web-only mode (skip Telegram); true = enable (needs a token from somewhere). */
  telegramEnabled?: boolean;
  adminId?: number;
  haUrl?: string;
  haToken?: string;
  externalUrl?: string;
}

export interface SetupFieldError {
  field: string;
  message: string;
}

function isHttpUrl(raw: string): boolean {
  try {
    const u = new URL(raw);
    return u.protocol === "http:" || u.protocol === "https:";
  } catch {
    return false;
  }
}

export function normalizeExternalUrl(raw: string): string {
  return raw.trim().replace(/\/+$/, "");
}

/**
 * Validate a PUT body. Only fields present are validated; returns the
 * normalized values to store. Never touches the network or the database.
 */
export function validateSetupInput(
  body: unknown,
): { ok: true; value: SetupInput } | { ok: false; errors: SetupFieldError[] } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, errors: [{ field: "", message: "Invalid JSON body" }] };
  }
  const b = body as Record<string, unknown>;
  const errors: SetupFieldError[] = [];
  const value: SetupInput = {};
  const provided = ["botToken", "telegramEnabled", "adminId", "haUrl", "haToken", "externalUrl"].filter(
    (k) => b[k] !== undefined,
  );
  if (provided.length === 0) {
    return { ok: false, errors: [{ field: "", message: "Nothing to update" }] };
  }

  if (b.telegramEnabled !== undefined) {
    if (typeof b.telegramEnabled !== "boolean") {
      errors.push({ field: "telegramEnabled", message: "telegramEnabled must be a boolean" });
    } else {
      value.telegramEnabled = b.telegramEnabled;
    }
  }
  if (b.botToken !== undefined) {
    if (typeof b.botToken !== "string" || !b.botToken.trim()) {
      errors.push({ field: "botToken", message: "botToken must be a non-empty string" });
    } else {
      value.botToken = b.botToken.trim();
    }
  }
  if (b.adminId !== undefined) {
    const parsed = parseAdminId(typeof b.adminId === "number" ? b.adminId : String(b.adminId ?? ""));
    if (parsed === null) {
      errors.push({ field: "adminId", message: "adminId must be a positive integer (your Telegram user ID)" });
    } else {
      value.adminId = parsed;
    }
  }
  if (b.haUrl !== undefined) {
    if (typeof b.haUrl !== "string" || !b.haUrl.trim() || !isHttpUrl(b.haUrl.trim())) {
      errors.push({ field: "haUrl", message: "haUrl must be a valid http(s) URL" });
    } else {
      value.haUrl = b.haUrl.trim().replace(/\/+$/, "");
    }
  }
  if (b.haToken !== undefined) {
    if (typeof b.haToken !== "string" || !b.haToken.trim()) {
      errors.push({ field: "haToken", message: "haToken must be a non-empty string" });
    } else {
      value.haToken = b.haToken;
    }
  }
  if (b.externalUrl !== undefined) {
    if (typeof b.externalUrl !== "string") {
      errors.push({ field: "externalUrl", message: "externalUrl must be a string" });
    } else if (b.externalUrl.trim() !== "" && !isHttpUrl(b.externalUrl.trim())) {
      errors.push({ field: "externalUrl", message: "externalUrl must be a valid http(s) URL or empty" });
    } else {
      value.externalUrl = normalizeExternalUrl(b.externalUrl);
    }
  }
  if (errors.length > 0) return { ok: false, errors };
  return { ok: true, value };
}

// ── Live probes (network; fetch is injectable for tests) ──

type FetchFn = typeof fetch;

export async function probeBotToken(
  token: string,
  fetchFn: FetchFn = fetch,
): Promise<{ ok: true; username: string } | { ok: false; error: string }> {
  try {
    const res = await fetchFn(`https://api.telegram.org/bot${token}/getMe`, {
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false, error: `Telegram rejected the token (HTTP ${res.status})` };
    const data = (await res.json()) as any;
    if (!data?.ok || typeof data?.result?.username !== "string") {
      return { ok: false, error: "Telegram rejected the token" };
    }
    return { ok: true, username: data.result.username as string };
  } catch (e) {
    return { ok: false, error: `Could not reach Telegram: ${(e as Error)?.message || e}` };
  }
}

export async function probeHa(
  url: string,
  token: string,
  fetchFn: FetchFn = fetch,
): Promise<{ ok: true; version: string } | { ok: false; error: string }> {
  try {
    const res = await fetchFn(`${url.replace(/\/+$/, "")}/api/config`, {
      headers: { Authorization: `Bearer ${token}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return { ok: false, error: `Home Assistant rejected the request (HTTP ${res.status})` };
    const data = (await res.json()) as any;
    if (typeof data?.version !== "string" || !data.version) {
      return { ok: false, error: "Home Assistant did not return a version" };
    }
    return { ok: true, version: data.version as string };
  } catch (e) {
    return { ok: false, error: `Could not reach Home Assistant: ${(e as Error)?.message || e}` };
  }
}
