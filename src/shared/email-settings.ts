import { getConfig, setConfig } from "@/db/config";

/**
 * SMTP settings for the automatic access emails, persisted in the `config`
 * table (same pattern as ha_url/ha_token/oidc_* in setup.ts).
 *
 * The password is WRITE-ONLY: it is stored but never returned by any public
 * view (`getPublicSmtpSettings` exposes only `hasPassword`), never logged
 * (`sanitizeMailError` scrubs it), and on update an empty/absent password
 * keeps the stored one.
 */

export type SmtpEncryption = "none" | "starttls" | "tls";

export interface SmtpSettings {
  host: string;
  port: number;
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  encryption: SmtpEncryption;
}

/** Public shape returned by the settings APIs: same fields, password replaced by hasPassword. */
export interface PublicSmtpSettings {
  host: string;
  port: number;
  username: string;
  hasPassword: boolean;
  fromAddress: string;
  fromName: string;
  encryption: SmtpEncryption;
}

export const SMTP_ENCRYPTIONS: SmtpEncryption[] = ["none", "starttls", "tls"];

export const EMPTY_SMTP_SETTINGS: SmtpSettings = {
  host: "",
  port: 587,
  username: "",
  password: "",
  fromAddress: "",
  fromName: "",
  encryption: "starttls",
};

const KEYS = {
  host: "smtp_host",
  port: "smtp_port",
  username: "smtp_username",
  password: "smtp_password",
  fromAddress: "smtp_from_address",
  fromName: "smtp_from_name",
  encryption: "smtp_encryption",
} as const;

export function isValidEmailAddress(value: unknown): value is string {
  return (
    typeof value === "string" &&
    value.length <= 254 &&
    /^[^\s@]+@[^\s@]+\.[^\s@]+$/.test(value.trim())
  );
}

/**
 * Parse an access `email` payload field: absent/null/empty → null (no mail,
 * API-compatible); a present non-empty value must look like an email.
 */
export function parseGuestEmailField(
  value: unknown,
): { ok: true; email: string | null } | { ok: false } {
  if (value === undefined || value === null) return { ok: true, email: null };
  if (typeof value !== "string") return { ok: false };
  const trimmed = value.trim();
  if (trimmed === "") return { ok: true, email: null };
  if (!isValidEmailAddress(trimmed)) return { ok: false };
  return { ok: true, email: trimmed.toLowerCase() };
}

export async function getSmtpSettings(): Promise<SmtpSettings> {
  // Sequential reads on purpose: concurrent first calls right after a DB
  // re-open can race getDb()'s lazy init (double init inserts).
  const host = await getConfig(KEYS.host);
  const portRaw = await getConfig(KEYS.port);
  const username = await getConfig(KEYS.username);
  const password = await getConfig(KEYS.password);
  const fromAddress = await getConfig(KEYS.fromAddress);
  const fromName = await getConfig(KEYS.fromName);
  const encryption = await getConfig(KEYS.encryption);
  const port = portRaw !== null && /^\d+$/.test(portRaw.trim()) ? Number(portRaw) : EMPTY_SMTP_SETTINGS.port;
  return {
    host: (host ?? "").trim(),
    port: port >= 1 && port <= 65535 ? port : EMPTY_SMTP_SETTINGS.port,
    username: username ?? "",
    password: password ?? "",
    fromAddress: (fromAddress ?? "").trim(),
    fromName: fromName ?? "",
    encryption: (SMTP_ENCRYPTIONS as string[]).includes(encryption ?? "")
      ? (encryption as SmtpEncryption)
      : EMPTY_SMTP_SETTINGS.encryption,
  };
}

export function toPublicSmtpSettings(s: SmtpSettings): PublicSmtpSettings {
  return {
    host: s.host,
    port: s.port,
    username: s.username,
    hasPassword: s.password.length > 0,
    fromAddress: s.fromAddress,
    fromName: s.fromName,
    encryption: s.encryption,
  };
}

export async function getPublicSmtpSettings(): Promise<PublicSmtpSettings> {
  return toPublicSmtpSettings(await getSmtpSettings());
}

export function isSmtpConfigured(s: Pick<SmtpSettings, "host" | "fromAddress">): boolean {
  return s.host.trim() !== "" && isValidEmailAddress(s.fromAddress);
}

/**
 * Validate an SMTP settings object from a request body (pure, no I/O).
 * `partial: true` = only the fields present are validated/returned (settings
 * save + test-endpoint override merge); an empty/absent password simply
 * leaves `password` out of the patch so the stored one is kept.
 */
export function validateSmtpInput(
  body: unknown,
): { ok: true; value: Partial<SmtpSettings> } | { ok: false; error: string } {
  if (!body || typeof body !== "object" || Array.isArray(body)) {
    return { ok: false, error: "smtp must be an object" };
  }
  const b = body as Record<string, unknown>;
  const value: Partial<SmtpSettings> = {};
  if (b.host !== undefined) {
    if (typeof b.host !== "string" || b.host.length > 253 || (b.host.trim() !== "" && /\s/.test(b.host.trim()))) {
      return { ok: false, error: "smtp.host must be a hostname without spaces" };
    }
    value.host = b.host.trim();
  }
  if (b.port !== undefined) {
    if (!Number.isInteger(b.port) || (b.port as number) < 1 || (b.port as number) > 65535) {
      return { ok: false, error: "smtp.port must be an integer between 1 and 65535" };
    }
    value.port = b.port as number;
  }
  if (b.username !== undefined) {
    if (typeof b.username !== "string" || b.username.length > 256) {
      return { ok: false, error: "smtp.username must be a string up to 256 characters" };
    }
    value.username = b.username;
  }
  if (b.password !== undefined) {
    if (typeof b.password !== "string" || b.password.length > 1024) {
      return { ok: false, error: "smtp.password must be a string up to 1024 characters" };
    }
    if (b.password !== "") value.password = b.password;
  }
  if (b.fromAddress !== undefined) {
    if (typeof b.fromAddress !== "string" || (b.fromAddress.trim() !== "" && !isValidEmailAddress(b.fromAddress))) {
      return { ok: false, error: "smtp.fromAddress must be a valid email address or empty" };
    }
    value.fromAddress = b.fromAddress.trim();
  }
  if (b.fromName !== undefined) {
    if (typeof b.fromName !== "string" || b.fromName.length > 128) {
      return { ok: false, error: "smtp.fromName must be a string up to 128 characters" };
    }
    value.fromName = b.fromName;
  }
  if (b.encryption !== undefined) {
    if (b.encryption !== "none" && b.encryption !== "starttls" && b.encryption !== "tls") {
      return { ok: false, error: "smtp.encryption must be one of: none, starttls, tls" };
    }
    value.encryption = b.encryption;
  }
  return { ok: true, value };
}

/** Merge a validated partial patch over base settings (empty password never clobbers). */
export function mergeSmtpSettings(base: SmtpSettings, patch: Partial<SmtpSettings>): SmtpSettings {
  return {
    host: patch.host ?? base.host,
    port: patch.port ?? base.port,
    username: patch.username ?? base.username,
    password: patch.password && patch.password !== "" ? patch.password : base.password,
    fromAddress: patch.fromAddress ?? base.fromAddress,
    fromName: patch.fromName ?? base.fromName,
    encryption: patch.encryption ?? base.encryption,
  };
}

/**
 * Persist a partial SMTP patch. Absent fields keep their stored values; an
 * absent/empty password keeps the stored password (write-only semantics).
 * Returns the public view (never the password).
 */
export async function saveSmtpSettings(patch: Partial<SmtpSettings>): Promise<PublicSmtpSettings> {
  const current = await getSmtpSettings();
  const next = mergeSmtpSettings(current, patch);
  await setConfig(KEYS.host, next.host);
  await setConfig(KEYS.port, String(next.port));
  await setConfig(KEYS.username, next.username);
  if (patch.password && patch.password !== "") {
    await setConfig(KEYS.password, next.password);
  }
  await setConfig(KEYS.fromAddress, next.fromAddress);
  await setConfig(KEYS.fromName, next.fromName);
  await setConfig(KEYS.encryption, next.encryption);
  return toPublicSmtpSettings(next);
}

/**
 * Render a send/transport error for logs and API responses WITHOUT secrets:
 * any occurrence of the configured password (or username, when distinctive)
 * is scrubbed, and the message is length-capped.
 */
export function sanitizeMailError(e: unknown, settings?: Pick<SmtpSettings, "password" | "username"> | null): string {
  let out = e instanceof Error ? e.message : String(e);
  const password = settings?.password ?? "";
  if (password) out = out.split(password).join("[redacted]");
  const username = settings?.username ?? "";
  if (username && username.length >= 4) out = out.split(username).join("[redacted]");
  out = out.replace(/\s+/g, " ").trim();
  if (out.length > 300) out = `${out.slice(0, 300)}…`;
  return out || "unknown mail error";
}
