/**
 * Frontend seam for automatic access emails (guest `email` field + SMTP
 * settings). Final backend contract (coordinator-reconciled):
 *
 *   Guest create/edit (POST/PUT guests) .. `email` (trimmed, required in UI)
 *   GET  /api/giltza/setup ............... `values.smtp` =
 *                                          {host, port, username, hasPassword,
 *                                           fromAddress, fromName, encryption}
 *   PUT  /api/giltza/setup ............... `{ smtp: { ...same, password } }`
 *                                          (password write-only: omitted =
 *                                          unchanged; full object otherwise)
 *   POST /api/giltza/email/test .......... `{ to, smtp? }` — `smtp` is the
 *                                          CURRENT form values, merged over
 *                                          the saved settings server-side;
 *                                          200 {success:true,sent:true} or a
 *                                          sanitized 400/502 error.
 *
 * `normalizeSmtpSettings` unwraps `{smtp}`, `{values:{smtp}}` and legacy
 * flat shapes, and NEVER copies a password out of a server payload: the
 * form field always starts empty (empty = unchanged).
 */

export const SETUP_PATH = "/api/giltza/setup";
export const EMAIL_TEST_PATH = "/api/giltza/email/test";

export type SmtpEncryption = "none" | "starttls" | "tls";

export interface SmtpSettings {
  host: string;
  port: number | null;
  username: string;
  fromAddress: string;
  fromName: string;
  hasPassword: boolean;
  /** Present only when the backend contract exposes a TLS mode. */
  encryption?: SmtpEncryption;
}

/** Editable SMTP form state (password is write-only: "" means unchanged). */
export interface SmtpSettingsForm {
  host: string;
  port: string;
  username: string;
  password: string;
  fromAddress: string;
  fromName: string;
  encryption: SmtpEncryption;
}

/** Pragmatic address check (RFC-lite): local@domain with a dotted host. */
const EMAIL_RE =
  /^[A-Za-z0-9.!#$%&'*+\/=?^_`{|}~-]+@[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]*[A-Za-z0-9])?)+$/;

export function normalizeEmailAddress(raw: unknown): string {
  return typeof raw === "string" ? raw.trim() : "";
}

export function isValidEmailAddress(raw: unknown): boolean {
  const value = normalizeEmailAddress(raw);
  if (value.length < 3 || value.length > 254) return false;
  const local = value.split("@")[0] ?? "";
  if (local.length > 64 || value.includes("..")) return false;
  return EMAIL_RE.test(value);
}

/** SMTP port: empty clears/unsets; otherwise an integer in 1–65535. */
export function isValidSmtpPort(raw: unknown): boolean {
  const value = String(raw ?? "").trim();
  if (value === "") return true;
  if (!/^\d+$/.test(value)) return false;
  const port = Number(value);
  return port >= 1 && port <= 65535;
}

function parseSmtpPort(raw: unknown): number | null {
  if (typeof raw === "number" && Number.isInteger(raw) && raw >= 1 && raw <= 65535) return raw;
  if (typeof raw === "string" && /^\d+$/.test(raw.trim())) {
    const port = Number(raw.trim());
    return port >= 1 && port <= 65535 ? port : null;
  }
  return null;
}

function parseEncryption(raw: unknown): SmtpEncryption | undefined {
  if (typeof raw !== "string") return undefined;
  const value = raw.trim().toLowerCase();
  if (value === "starttls") return "starttls";
  if (value === "tls" || value === "ssl" || value === "smtps") return "tls";
  if (value === "none" || value === "plain" || value === "") return "none";
  return undefined;
}

function asRecord(raw: unknown): Record<string, unknown> {
  return raw && typeof raw === "object" && !Array.isArray(raw) ? (raw as Record<string, unknown>) : {};
}

function firstString(rec: Record<string, unknown>, keys: string[]): string {
  for (const key of keys) {
    const value = rec[key];
    if (typeof value === "string") return value;
  }
  return "";
}

function unwrapSmtpRecord(raw: unknown): Record<string, unknown> {
  const outer = asRecord(raw);
  const candidates = [
    outer.smtp,
    asRecord(outer.values).smtp,
    asRecord(outer.settings).smtp,
    outer.values,
    outer.settings,
    outer,
  ];
  for (const candidate of candidates) {
    const rec = asRecord(candidate);
    if (Object.keys(rec).length > 0) return rec;
  }
  return outer;
}

/** Server payload (any tolerated wrapper/alias) → canonical settings. */
export function normalizeSmtpSettings(raw: unknown): SmtpSettings {
  const rec = unwrapSmtpRecord(raw);
  const encryptionRaw = rec.encryption ?? rec.security ?? rec.tlsMode;
  const encryption = parseEncryption(encryptionRaw);
  const settings: SmtpSettings = {
    host: firstString(rec, ["host", "smtpHost"]),
    port: parseSmtpPort(rec.port ?? rec.smtpPort),
    username: firstString(rec, ["username", "smtpUsername", "user"]),
    fromAddress: firstString(rec, ["fromAddress", "fromEmail", "from"]),
    fromName: firstString(rec, ["fromName", "senderName"]),
    hasPassword:
      rec.hasPassword === true || rec.passwordSet === true || rec.hasSmtpPassword === true,
  };
  // Only expose the TLS mode when the backend actually sent one.
  if (encryption !== undefined || encryptionRaw !== undefined) {
    settings.encryption = encryption ?? "none";
  }
  return settings;
}

export function emptySmtpSettings(): SmtpSettings {
  return { host: "", port: null, username: "", fromAddress: "", fromName: "", hasPassword: false };
}

export function smtpFormFromSettings(saved: SmtpSettings): SmtpSettingsForm {
  return {
    host: saved.host,
    port: saved.port === null ? "" : String(saved.port),
    username: saved.username,
    password: "",
    fromAddress: saved.fromAddress,
    fromName: saved.fromName,
    encryption: saved.encryption ?? "starttls",
  };
}

function formPortValue(form: SmtpSettingsForm): number | null {
  const raw = String(form.port ?? "").trim();
  return raw === "" ? null : Number(raw);
}

/** Full current `smtp` object (shared by the save PUT and the test POST). */
function currentSmtpObject(
  form: SmtpSettingsForm,
  saved?: SmtpSettings,
): Record<string, unknown> {
  const smtp: Record<string, unknown> = {
    host: form.host.trim(),
    port: formPortValue(form),
    username: form.username.trim(),
    fromAddress: form.fromAddress.trim(),
    fromName: form.fromName.trim(),
  };
  if (saved?.encryption !== undefined) smtp.encryption = form.encryption;
  if (form.password !== "") smtp.password = form.password;
  return smtp;
}

/**
 * PUT /setup body: `{ smtp: { ...current values, password? } }`. The full
 * object is sent so the payload is correct under both merge and replace
 * semantics; an empty password field is omitted (server keeps the stored
 * secret). `encryption` rides along only when the backend exposed it.
 */
export function buildSmtpSavePayload(
  form: SmtpSettingsForm,
  saved: SmtpSettings,
): { smtp: Record<string, unknown> } {
  return { smtp: currentSmtpObject(form, saved) };
}

export function smtpFormIsDirty(form: SmtpSettingsForm, saved: SmtpSettings): boolean {
  if (form.password !== "") return true;
  if (form.host.trim() !== saved.host) return true;
  if (formPortValue(form) !== saved.port) return true;
  if (form.username.trim() !== saved.username) return true;
  if (form.fromAddress.trim() !== saved.fromAddress) return true;
  if (form.fromName.trim() !== saved.fromName) return true;
  if (saved.encryption !== undefined && form.encryption !== saved.encryption) return true;
  return false;
}

/**
 * Test-email payload: the CURRENT form values (unsaved allowed), merged
 * over the saved settings server-side. The password rides along only
 * when typed — empty means "use the stored one".
 *
 * `emailLocale` carries the settings user's ACTIVE UI locale (the
 * `lang` ref from `src/web/lib/i18n.ts`: the in-app override when set,
 * otherwise the browser language mapped to a supported locale). It is
 * always a supported `Lang`, never a raw browser tag; omitted -> the
 * server renders the Spanish fallback.
 */
export function buildSmtpTestPayload(
  to: string,
  form: SmtpSettingsForm,
  saved?: SmtpSettings,
  emailLocale?: string,
): { to: string; smtp: Record<string, unknown>; emailLocale?: string } {
  const payload: { to: string; smtp: Record<string, unknown>; emailLocale?: string } = {
    to: to.trim(),
    smtp: currentSmtpObject(form, saved),
  };
  if (emailLocale) payload.emailLocale = emailLocale;
  return payload;
}
