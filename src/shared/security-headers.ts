// T12/T13: security headers for every response, plus HSTS driven by the
// EFFECTIVE public URL (environment first, then the `external_url` row saved
// via the setup wizard / Ajustes) instead of the env variable alone.
//
// Header policy by route class:
// - HTML documents: full set — CSP, X-Frame-Options, nosniff,
//   Referrer-Policy: no-referrer, minimal Permissions-Policy, HSTS when the
//   effective public URL is https.
// - API JSON (`/api/*`, `/mcp`): nosniff, X-Frame-Options, Referrer-Policy
//   (guest API paths embed the slug credential) and Permissions-Policy, but
//   NO CSP — a JSON/stream response is not a document, so CSP would be
//   ignored by browsers.
// - Other (static assets under `/_astro/`, icons, sw.js, manifests):
//   nosniff only (plus HSTS when https); document-oriented headers do not
//   apply to subresources.
//
// Referrer-Policy is `no-referrer` everywhere documents/APIs are served:
// the guest slug is a credential in the URL path (`/guest/<slug>`), so no
// outbound request (tiles, Photon search, external links) may carry it in a
// Referer header. The admin console gets the same treatment.

import { explicitEntry } from "@/env";
import { isHttpsUrl } from "./giltza";

export const HSTS_HEADER_VALUE = "max-age=31536000; includeSubDomains";

/** Geolocation stays available to same-origin code (guest "use my location"
 *  and the admin map picker); everything else listed is denied outright. */
export const PERMISSIONS_POLICY = "geolocation=(self), camera=(), microphone=(), payment=()";

export type SecurityRouteClass = "html" | "api" | "other";

export function securityRouteClass(pathname: string, contentType?: string | null): SecurityRouteClass {
  const path = pathname || "/";
  if (path.startsWith("/api/") || path === "/mcp") return "api";
  if ((contentType ?? "").toLowerCase().includes("text/html")) return "html";
  // Extensionless paths are documents (Astro pages and redirects); paths
  // with a file extension are static assets (/_astro/*, icons, sw.js,
  // manifest.webmanifest).
  if (/\.[a-z0-9]+$/i.test(path)) return "other";
  return "html";
}

export type FrameAncestors = "'none'" | "'self'";

/**
 * Anti-framing stance per path:
 * - Guest pages (`/guest/<slug>`): `'none'` unconditionally — the slug is a
 *   credential, the page must never be framed (not even same-origin, and not
 *   even when an X-Ingress-Path header rides along).
 * - `/docs`: `'self'` because the admin console embeds it in a same-origin
 *   iframe (the "API docs" view in AccessConsole).
 * - Ingress requests: `'self'` because the Home Assistant frontend frames
 *   the add-on panel same-origin through Supervisor ingress. `'self'` still
 *   blocks every cross-origin embedder, so a forged ingress header on a
 *   standalone install cannot be used for clickjacking.
 * - Everything else: `'none'`.
 */
export function frameAncestorsFor(pathname: string, ingress: boolean): FrameAncestors {
  if (pathname.startsWith("/guest/")) return "'none'";
  if (pathname === "/docs" || ingress) return "'self'";
  return "'none'";
}

/**
 * CSP for HTML documents. Anchored on `default-src 'self'`,
 * `object-src 'none'` and the anti-framing `frame-ancestors` above.
 * Narrow allowances, each verified against what this app actually loads:
 * - script-src 'unsafe-inline': Astro emits two inline bootstrap scripts in
 *   every HTML response (the `astro:load` dispatcher and the astro-island
 *   element definition), in production and dev alike. No external script
 *   origin is allowed.
 * - style-src 'unsafe-inline': Vue `:style` bindings, reka-ui popper styles
 *   and MapLibre container styles are written as inline style attributes,
 *   and Astro ships an inline <style> for astro-island.
 * - img-src data:/blob:: the CSS check-mark SVG is a data URI and QR/sprite
 *   rendering uses blob/data images; the two tile hosts also serve the map
 *   sprite images.
 * - connect-src tile/Photon hosts: MapLibre fetches style JSON, tiles and
 *   glyphs from basemaps.cartocdn.com (demotiles.maplibre.org is the built-in
 *   fallback style), and the geo picker searches via photon.komoot.io.
 * - worker-src blob:: MapLibre's worker is bundled same-origin but some
 *   browsers fall back to a blob worker.
 * - frame-src 'self': the console embeds /docs same-origin.
 */
export function buildContentSecurityPolicy(frameAncestors: FrameAncestors): string {
  return [
    "default-src 'self'",
    "script-src 'self' 'unsafe-inline'",
    "style-src 'self' 'unsafe-inline'",
    "img-src 'self' data: blob: https://basemaps.cartocdn.com https://demotiles.maplibre.org",
    "font-src 'self' data:",
    "connect-src 'self' https://basemaps.cartocdn.com https://demotiles.maplibre.org https://photon.komoot.io",
    "worker-src 'self' blob:",
    "manifest-src 'self'",
    "frame-src 'self'",
    "object-src 'none'",
    "base-uri 'self'",
    "form-action 'self'",
    `frame-ancestors ${frameAncestors}`,
  ].join("; ");
}

export interface SecurityHeaderOptions {
  pathname: string;
  contentType?: string | null;
  /** True when the request arrived through Supervisor ingress. */
  ingress?: boolean;
  /** True when the EFFECTIVE public URL is https (see resolver below). */
  https?: boolean;
}

/** Pure header builder: route class + framing stance + HSTS decision. */
export function buildSecurityHeaders(opts: SecurityHeaderOptions): Record<string, string> {
  const routeClass = securityRouteClass(opts.pathname, opts.contentType);
  const headers: Record<string, string> = {
    "X-Content-Type-Options": "nosniff",
  };
  if (opts.https) {
    headers["Strict-Transport-Security"] = HSTS_HEADER_VALUE;
  }
  if (routeClass === "other") {
    // Static assets are not documents: framing/referrer/permissions/CSP
    // headers would be meaningless there.
    return headers;
  }
  const frameAncestors = frameAncestorsFor(opts.pathname, !!opts.ingress);
  headers["X-Frame-Options"] = frameAncestors === "'self'" ? "SAMEORIGIN" : "DENY";
  headers["Referrer-Policy"] = "no-referrer";
  headers["Permissions-Policy"] = PERMISSIONS_POLICY;
  if (routeClass === "html") {
    headers["Content-Security-Policy"] = buildContentSecurityPolicy(frameAncestors);
  }
  return headers;
}

/** Apply `buildSecurityHeaders` to a response in place (best-effort). */
export function applySecurityHeaders(response: Response, opts: SecurityHeaderOptions): Response {
  try {
    for (const [name, value] of Object.entries(buildSecurityHeaders(opts))) {
      response.headers.set(name, value);
    }
  } catch {
    /* headers are best-effort only; never break the response */
  }
  return response;
}

// ── Effective-URL HSTS (T13) ──
//
// Precedence mirrors `getEffectiveConfig` in `@/shared/setup`: an explicit
// EXTERNAL_URL (env/options) wins; otherwise the DB `external_url` row saved
// via the wizard/Ajustes applies. HSTS is emitted only when that effective
// URL is https — never for http, never when unset.
//
// Cost: `getEffectiveConfig()` issues 11 config queries, so it must not run
// per request. The resolver below reads only the `external_url` key (one
// query) and caches the answer for 60s; concurrent requests share one
// in-flight read. Saving the URL through PUT /api/giltza/setup invalidates
// the cache immediately, so the TTL is only a safety net for out-of-band DB
// writes (a restarted process also re-reads).

export const EFFECTIVE_HTTPS_CACHE_TTL_MS = 60_000;

export interface EffectiveHttpsDeps {
  /** Explicit operator value; defaults to the live env/options read. */
  readExplicitExternalUrl?: () => string;
  /** DB fallback; defaults to the single `external_url` config row. */
  readDbExternalUrl?: () => Promise<string | null>;
  ttlMs?: number;
  now?: () => number;
}

export interface EffectiveHttpsResolver {
  isHttps: () => Promise<boolean>;
  invalidate: () => void;
}

export function createEffectiveHttpsResolver(deps: EffectiveHttpsDeps = {}): EffectiveHttpsResolver {
  const readExplicit =
    deps.readExplicitExternalUrl ?? (() => explicitEntry("EXTERNAL_URL").value);
  const readDb =
    deps.readDbExternalUrl ??
    (async () => {
      const { getConfig } = await import("@/db/config");
      return getConfig("external_url");
    });
  const ttlMs = deps.ttlMs ?? EFFECTIVE_HTTPS_CACHE_TTL_MS;
  const now = deps.now ?? (() => Date.now());

  let cached: { https: boolean; expiresAt: number } | null = null;
  let inflight: Promise<boolean> | null = null;

  const invalidate = (): void => {
    cached = null;
  };

  const isHttps = async (): Promise<boolean> => {
    try {
      const explicit = (readExplicit() ?? "").trim();
      if (explicit) return isHttpsUrl(explicit);
    } catch {
      /* fall through to the DB value */
    }
    if (cached && now() < cached.expiresAt) return cached.https;
    if (!inflight) {
      inflight = (async () => {
        try {
          const https = isHttpsUrl((await readDb()) ?? "");
          cached = { https, expiresAt: now() + ttlMs };
          return https;
        } catch {
          // DB unavailable: no HSTS (fail open for the header only, and do
          // not cache the failure so the next request retries).
          return false;
        } finally {
          inflight = null;
        }
      })();
    }
    return inflight;
  };

  return { isHttps, invalidate };
}

/** Process-wide resolver used by the middleware (60s TTL, see above). */
export const effectiveHttps = createEffectiveHttpsResolver();

/** Drop the cached effective-URL decision (called when setup saves a URL). */
export function invalidateEffectiveHttpsCache(): void {
  effectiveHttps.invalidate();
}
