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
  "https://github.com/mikelgmh/giltza#exposing-the-console-publicly";

export type PublicHealthState =
  | "unknown"
  | "checking"
  | "ok"
  | "version-mismatch"
  | "unreachable"
  | "not-configured";

/**
 * What the console actually shows. Adds `saved-not-verified`: a URL is
 * saved and even answers the probe, but it is not a public https address
 * (see `isPublicWebUrl`), so guest links may still fail away from home.
 * Derived by the console from the probe result + the saved URL.
 */
export type PublicHealthDisplayState = PublicHealthState | "saved-not-verified";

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

const IPV4_RE = /^(\d{1,3})\.(\d{1,3})\.(\d{1,3})\.(\d{1,3})$/;

/**
 * IPv4 ranges that are never a public server address: private (10/8,
 * 172.16/12, 192.168/16), loopback (127/8), link-local (169.254/16),
 * "this network"/unspecified (0/8, incl. 0.0.0.0), CGNAT shared space
 * (100.64/10), benchmarking (198.18/15), the TEST-NET documentation
 * ranges (192.0.2/24, 198.51.100/24, 203.0.113/24) and multicast/reserved
 * (224/4 and above, incl. 255.255.255.255).
 */
function isPrivateIpv4(a: number, b: number, c: number): boolean {
  return (
    a === 0 ||
    a === 10 ||
    a === 100 && b >= 64 && b <= 127 ||
    a === 127 ||
    a === 169 && b === 254 ||
    a === 172 && b >= 16 && b <= 31 ||
    a === 192 && b === 168 ||
    a === 192 && b === 0 && c === 2 ||
    a === 198 && (b === 18 || b === 19) ||
    a === 198 && b === 51 && c === 100 ||
    a === 203 && b === 0 && c === 113 ||
    a >= 224
  );
}

/** Parse a dotted quad; null when malformed or an octet exceeds 255. */
function parseIpv4(host: string): [number, number, number] | null {
  const m = IPV4_RE.exec(host);
  if (!m) return null;
  const parts = m.slice(1).map(Number);
  if (parts.some((n) => n > 255)) return null;
  return [parts[0]!, parts[1]!, parts[2]!];
}

/**
 * IPv6 subset: only global unicast (2000::/3) counts as public. Loopback
 * (::1), unspecified (::), link-local (fe80::/10) and unique-local
 * (fc00::/7) never do, nor does the documentation range 2001:db8::/32.
 * IPv4-mapped/compatible forms (`::ffff:a.b.c.d`, serialized by URL as
 * hex groups) are judged by the embedded IPv4 address.
 */
function isPublicIpv6(hostRaw: string): boolean {
  const host = hostRaw.replace(/^\[|\]$/g, "").split("%")[0]!.toLowerCase();
  if (host === "::1" || host === "::") return false;
  // Embedded dotted IPv4 (::ffff:192.168.0.1 / ::192.168.0.1).
  const embedded = host.slice(host.lastIndexOf(":") + 1);
  if (embedded.includes(".")) {
    const v4 = parseIpv4(embedded);
    if (v4) return !isPrivateIpv4(v4[0], v4[1], v4[2]);
    if (host.startsWith("::ffff:")) {
      // Canonical hex form of a mapped address: ::ffff:c0a8:0101.
      const tail = host.slice("::ffff:".length).split(":");
      if (tail.length === 2) {
        const hi = parseInt(tail[0]!, 16);
        const lo = parseInt(tail[1]!, 16);
        if (Number.isFinite(hi) && Number.isFinite(lo)) {
          return !isPrivateIpv4(hi >> 8, hi & 0xff, lo >> 8);
        }
      }
    }
    return false;
  }
  if (host.includes("::ffff:")) {
    const tail = host.slice(host.indexOf("::ffff:") + "::ffff:".length).split(":");
    if (tail.length === 2) {
      const hi = parseInt(tail[0]!, 16);
      const lo = parseInt(tail[1]!, 16);
      if (Number.isFinite(hi) && Number.isFinite(lo)) {
        return !isPrivateIpv4(hi >> 8, hi & 0xff, lo >> 8);
      }
    }
    return false;
  }
  const firstToken = host.startsWith("::") ? "0" : host.split(":")[0]!;
  const first = parseInt(firstToken, 16);
  if (!Number.isFinite(first)) return false;
  if ((first & 0xfe00) === 0xfc00) return false; // fc00::/7 unique local
  if ((first & 0xffc0) === 0xfe80) return false; // fe80::/10 link local
  if ((first & 0xe000) !== 0x2000) return false; // not 2000::/3 global unicast
  if (first === 0x2001) {
    const second = parseInt(host.split(":")[1] ?? "", 16);
    if (second === 0x0db8) return false; // 2001:db8::/32 documentation
  }
  return true;
}

/**
 * Conservative classification used only for honest UI wording (never to
 * reject a saved URL — LAN/http setups stay savable on purpose):
 *
 * true only for an `https:` URL whose host is a public DNS name (contains
 * a dot) or a public IP literal. False for: unparseable input, non-https,
 * `localhost` (and subdomains), `*.local` (incl. trailing-dot forms),
 * bare single-label hosts, private/loopback/link-local/reserved IPs and
 * empty DNS labels. A public IPv4 literal (e.g. https://203.0.113.10 is
 * TEST-NET-3 documentation space, so use a routable one such as
 * https://93.184.216.34) classifies as public.
 */
export function isPublicWebUrl(urlString: string): boolean {
  let url: URL;
  try {
    url = new URL(urlString.trim());
  } catch {
    return false;
  }
  if (url.protocol !== "https:") return false;
  const host = url.hostname.toLowerCase().replace(/\.+$/, "");
  if (!host) return false;
  if (host.includes(":")) return isPublicIpv6(host);
  const v4 = parseIpv4(host);
  if (v4) return !isPrivateIpv4(v4[0], v4[1], v4[2]);
  const labels = host.split(".");
  if (labels.some((label) => label === "")) return false;
  if (labels.every((label) => /^\d+$/.test(label))) return false; // malformed IPv4 attempt
  if (host === "localhost" || host.endsWith(".localhost")) return false;
  if (host.endsWith(".local")) return false;
  if (labels.length < 2) return false; // bare single-label host
  return true;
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
