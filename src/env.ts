import { readFileSync, existsSync, mkdirSync } from "fs";

function isAddon(): boolean {
  return !!process.env.SUPERVISOR_TOKEN;
}

function readAddonConfig(): Record<string, unknown> {
  try {
    return JSON.parse(readFileSync("/data/options.json", "utf-8"));
  } catch {
    return {};
  }
}

const addonCfg = isAddon() ? readAddonConfig() : {};

function addonStr(key: string, fallback = ""): string {
  const v = addonCfg[key];
  if (typeof v === "number") return String(v);
  if (typeof v === "string" && v) return v;
  return fallback;
}

function defaultDbUrl(): string {
  if (process.env.DATABASE_URL) return process.env.DATABASE_URL;
  // /data is the persistent add-on storage (survives updates). Never use
  // a relative path here: the working directory inside the container (/app)
  // is wiped on every add-on update.
  if (isAddon()) {
    try {
      if (!existsSync("/data")) mkdirSync("/data", { recursive: true });
    } catch {
      // best effort: bun:sqlite will surface a clear error if it fails
    }
    return "/data/bot.sqlite";
  }
  return "bot.sqlite";
}

export const HA_URL = process.env.HA_URL ?? (isAddon() ? "http://supervisor/core" : "");
export const HA_TOKEN = process.env.HA_TOKEN ?? process.env.SUPERVISOR_TOKEN ?? "";
export const DATABASE_PROVIDER = process.env.DATABASE_PROVIDER ?? "sqlite";
export const DATABASE_URL = defaultDbUrl();

/**
 * T11: log-safe rendering of a database target. Never emits userinfo
 * (username/password), query parameters or fragments — those can carry
 * secrets (`?password=…`, `sslmode`, …). Postgres renders as
 * `host[:port]/dbname` exactly as parsed; sqlite paths and `:memory:`
 * carry no credentials and pass through unchanged. Anything URL-shaped
 * that cannot be parsed is never echoed back.
 */
export function redactDatabaseUrl(url: string): string {
  const raw = String(url ?? "").trim();
  if (!raw) return "(none)";
  let parsed: URL;
  try {
    parsed = new URL(raw);
  } catch {
    return raw.includes("://") ? "(unparseable database url)" : raw;
  }
  const scheme = parsed.protocol.replace(/:+$/, "").toLowerCase();
  if (scheme === "postgres" || scheme === "postgresql") {
    if (parsed.host) return `${parsed.host}${parsed.pathname}`;
    return parsed.pathname && parsed.pathname !== "/" ? `(no host)${parsed.pathname}` : "(no host)";
  }
  if (scheme === "file") {
    return parsed.pathname || "(no path)";
  }
  if (parsed.host) return `${parsed.host}${parsed.pathname}`;
  return parsed.pathname || "(unparseable database url)";
}

/** T11: `provider — target` for boot logs, with the target redacted. */
export function formatDatabaseTarget(provider: string, url: string): string {
  return `${provider} — ${redactDatabaseUrl(url)}`;
}
/**
 * Static secret from the environment. Empty when unset so the server can
 * fall back to the persisted `session_secret` row in the DB (generated on
 * first boot — see `ensureSessionSecret` in `@/shared/auth`). The literal
 * default `"change-me-in-production"` is no longer used anywhere.
 */
export const SESSION_SECRET = process.env.SESSION_SECRET ?? "";
export const SUPERVISOR_TOKEN = process.env.SUPERVISOR_TOKEN ?? "";

/** Where an explicit (env/options) value came from. */
export type ExplicitSource = "env" | "options" | "none";

export interface ExplicitEntry {
  value: string;
  source: ExplicitSource;
}

/**
 * Read one explicit operator value, distinguishing environment variable
 * (`env`) from add-on options file (`options`). Mirrors how the module
 * constants above are resolved, without the implicit Supervisor defaults
 * (those are applied by `@/shared/setup` so they can be tracked separately).
 */
export function explicitEntry(envKey: string, optKey?: string): ExplicitEntry {
  const ev = process.env[envKey];
  if (typeof ev === "string" && ev.trim() !== "") return { value: ev, source: "env" };
  if (optKey) {
    const ov = addonStr(optKey);
    if (ov) return { value: ov, source: "options" };
  }
  return { value: "", source: "none" };
}
/** Public base URL for shareable guest links (standalone override via env; the web UI owns it otherwise). Empty = not configured. */
export const EXTERNAL_URL = (process.env.EXTERNAL_URL ?? "").replace(/\/+$/, "");
export const IS_ADDON = isAddon();
export const INGRESS_URL = process.env.INGRESS_URL ?? "";
export const INGRESS_ENTRY = process.env.INGRESS_ENTRY ?? "";
/** Add-on version (must match config.yaml). Printed at startup and served
 * by /api/giltza/status so you can confirm which build is running. */
export const APP_VERSION = "2.42.2";

// Validation is done in src/cron.ts (entry point) to allow tests to import env.ts without process.exit
