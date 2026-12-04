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
      // best effort; bun:sqlite will surface a clear error if it fails
    }
    return "/data/bot.sqlite";
  }
  return "bot.sqlite";
}

export const ADMIN_ID = parseInt(process.env.ADMIN_ID ?? addonStr("admin_id"), 10);
export const BOT_TOKEN = process.env.BOT_TOKEN ?? addonStr("bot_token");
export const HA_URL = process.env.HA_URL ?? (isAddon() ? "http://supervisor/core" : "");
export const HA_TOKEN = process.env.HA_TOKEN ?? process.env.SUPERVISOR_TOKEN ?? "";
export const BOT_MODE = process.env.BOT_MODE ?? "polling";
export const PORT = process.env.PORT ?? addonStr("port", "8099");
export const WEBHOOK_URL = process.env.WEBHOOK_URL ?? "";
export const DATABASE_PROVIDER = process.env.DATABASE_PROVIDER ?? "sqlite";
export const DATABASE_URL = defaultDbUrl();
export const SESSION_SECRET = process.env.SESSION_SECRET ?? "change-me-in-production";
/** Public base URL for shareable guest links (e.g. https://puertas.example.com). Empty = not configured. */
export const EXTERNAL_URL = (process.env.EXTERNAL_URL ?? addonStr("external_url")).replace(/\/+$/, "");
export const IS_ADDON = isAddon();
export const INGRESS_URL = process.env.INGRESS_URL ?? "";
export const INGRESS_ENTRY = process.env.INGRESS_ENTRY ?? "";
/** Add-on version (must match config.yaml). Printed at startup and served
 * by /api/giltza/status so you can confirm which build is running. */
export const APP_VERSION = "1.0.8";

// Validation is done in bot.ts (entry point) to allow tests to import env.ts without process.exit
