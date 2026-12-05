/**
 * Comma-separated trusted-proxy list ("1.2.3.4, proxy.lan").
 * Pure module (no I/O): safe to import from Vue components and unit tests.
 */

/** Canonical "a, b" form, "" for blank input, or null when invalid. */
export function normalizeTrustedProxies(raw: string): string | null {
  if (raw.trim() === "") return "";
  const parts: string[] = [];
  for (const token of raw.split(",")) {
    const s = token.trim().replace(/^\[|\]$/g, "");
    if (s === "" || !/^[A-Za-z0-9_.\-:]+$/.test(s)) return null;
    parts.push((s.startsWith("::ffff:") ? s.slice("::ffff:".length) : s).toLowerCase());
  }
  return parts.join(", ");
}

/** True when the value is blank (no proxies) or a valid list. */
export function isValidTrustedProxies(raw: string): boolean {
  return normalizeTrustedProxies(raw) !== null;
}
