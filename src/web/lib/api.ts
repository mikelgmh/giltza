/**
 * Resolve an app path against the ingress prefix.
 *
 * The Supervisor serves the add-on UI under a prefix such as
 * `/api/hassio_ingress/<token>/`, and `src/web/middleware.ts` injects
 * `<base href="<prefix>/">` into every HTML page. Vite-bundled `fetch`
 * calls are NOT rewritten by the middleware (it only touches text/html),
 * so every client request must prepend the prefix itself.
 */
export function ingressBase(): string {
  if (typeof document === "undefined") return "";
  const base = document.querySelector("base")?.getAttribute("href") ?? "";
  if (!base || base === "/") return "";
  return base.endsWith("/") ? base.slice(0, -1) : base;
}

/** Prefix `path` with the ingress base when present (`/api/giltza/x` → `<base>/api/giltza/x`). */
export function apiUrl(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${ingressBase()}${p}`;
}

/** Absolute shareable URL for a guest link.
 * Uses `externalBase` (the public URL from /api/giltza/status) when set,
 * otherwise falls back to the current origin + ingress prefix (HA-only). */
export function guestUrl(slug: string, externalBase?: string | null): string {
  if (externalBase) return `${externalBase}/guest/${slug}`;
  return `${window.location.origin}${apiUrl(`/guest/${slug}`)}`;
}
