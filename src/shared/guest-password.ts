/**
 * Guest multi-device password rules (shared client/server validation).
 * Requiere: min 8, max 128, 1 minuscula, 1 mayuscula, 1 numero y 1 caracter especial.
 */
export function isStrongGuestPassword(pw: string): boolean {
  if (typeof pw !== "string") return false;
  if (pw.length < 8 || pw.length > 128) return false;
  if (!/[a-z]/.test(pw)) return false;
  if (!/[A-Z]/.test(pw)) return false;
  if (!/[0-9]/.test(pw)) return false;
  if (!/[^A-Za-z0-9]/.test(pw)) return false;
  return true;
}
