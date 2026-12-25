import { isStrongGuestPassword } from "./guest-password";

/**
 * Local administrator account rules for standalone mode (pure, no I/O):
 * shared by the wizard/login client validation and the server endpoints.
 *
 * Password strength reuses the multi-device guest rules
 * (`isStrongGuestPassword`: 8–128 chars, upper + lower + digit + symbol) so
 * the project keeps a single password policy. Usernames are stored and
 * looked up normalized (trimmed, lower-cased) so uniqueness and login are
 * case-insensitive.
 */

export function normalizeLocalUsername(raw: unknown): string {
  return typeof raw === "string" ? raw.trim().toLowerCase() : "";
}

export function isValidLocalUsername(raw: unknown): boolean {
  if (typeof raw !== "string") return false;
  const u = raw.trim();
  if (u.length < 3 || u.length > 64) return false;
  return /^[A-Za-z0-9][A-Za-z0-9._-]*$/.test(u);
}

export function isValidLocalPassword(raw: unknown): boolean {
  return typeof raw === "string" && isStrongGuestPassword(raw);
}

export interface LocalAccountFieldError {
  field: string;
  message: string;
}

/** Validate a username+password pair; empty array means valid. */
export function validateLocalAccountFields(username: unknown, password: unknown): LocalAccountFieldError[] {
  const errors: LocalAccountFieldError[] = [];
  if (!isValidLocalUsername(username)) {
    errors.push({ field: "localUsername", message: "username must be 3-64 characters (letters, digits, '.', '_' or '-')" });
  }
  if (!isValidLocalPassword(password)) {
    errors.push({
      field: "localPassword",
      message: "password must be 8+ characters with upper, lower, number and symbol",
    });
  }
  return errors;
}
