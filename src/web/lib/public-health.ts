/**
 * Browser-side check of the public URL (`externalUrl + /api/giltza/health`).
 *
 * Pure helpers are unit-tested (`interpretHealthPayload`, `publicHealthUrl`);
 * `checkPublicHealth` only wraps them around an injectable `fetch` so tests
 * never touch the network.
 */

export const PUBLIC_HEALTH_PATH = "/api/giltza/health";
export const PUBLIC_HEALTH_TIMEOUT_MS = 8000;
export const PUBLIC_HEALTH_DOC_URL =
  "https://github.com/mikelgmh/giltza#-exposing-the-console-publicly";

export type PublicHealthState =
  | "unknown"
  | "checking"
  | "ok"
  | "version-mismatch"
  | "unreachable"
  | "not-configured";

export interface PublicHealthResult {
  state: Exclude<PublicHealthState, "unknown" | "checking">;
  /** Version reported by the public endpoint (when it answered). */
  version?: string | null;
}

export interface HealthPayloadLike {
  ok?: unknown;
  app?: unknown;
  version?: unknown;
  externalUrl?: unknown;
  checks?: unknown;
}

/** Join the saved public URL with the health path (no double slashes). */
export function publicHealthUrl(externalUrl: string): string {
  return `${externalUrl.trim().replace(/\/+$/, "")}${PUBLIC_HEALTH_PATH}`;
}

/**
 * Decide the banner state from an already-parsed health payload.
 * `expectedVersion` is the console build (`status.appVersion`); a different
 * version answering publicly means a stale deploy/proxy in front.
 */
export function interpretHealthPayload(
  payload: unknown,
  expectedVersion?: string | null,
): PublicHealthResult {
  if (!payload || typeof payload !== "object") return { state: "unreachable" };
  const p = payload as HealthPayloadLike;
  if (p.ok !== true || p.app !== "giltza" || typeof p.version !== "string") {
    return { state: "unreachable" };
  }
  if (expectedVersion && p.version !== expectedVersion) {
    return { state: "version-mismatch", version: p.version };
  }
  return { state: "ok", version: p.version };
}

type FetchFn = (input: string, init?: RequestInit) => Promise<Response>;

export async function checkPublicHealth(
  externalUrl: string,
  opts: {
    expectedVersion?: string | null;
    fetchFn?: FetchFn;
    timeoutMs?: number;
  } = {},
): Promise<PublicHealthResult> {
  const { expectedVersion = null, fetchFn = fetch, timeoutMs = PUBLIC_HEALTH_TIMEOUT_MS } = opts;
  if (!externalUrl.trim()) return { state: "not-configured" };
  const controller = new AbortController();
  const timer = setTimeout(() => controller.abort(), timeoutMs);
  try {
    const res = await fetchFn(publicHealthUrl(externalUrl), {
      headers: { Accept: "application/json" },
      signal: controller.signal,
    });
    if (!res.ok) return { state: "unreachable" };
    const text = await res.text();
    // Proxy/ingress failures come back as HTML: never JSON.parse those.
    if (/^\s*</.test(text)) return { state: "unreachable" };
    let payload: unknown;
    try {
      payload = JSON.parse(text);
    } catch {
      return { state: "unreachable" };
    }
    return interpretHealthPayload(payload, expectedVersion);
  } catch {
    return { state: "unreachable" };
  } finally {
    clearTimeout(timer);
  }
}
