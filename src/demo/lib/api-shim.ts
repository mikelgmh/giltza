// Demo-only replacement for src/web/lib/api.ts, wired through a Vite
// alias in astro.config.demo.ts so production files stay untouched.
//
// Why: the production ingressBase() reads the DOM <base> element, which
// does not exist during static prerendering — SSR logo URLs therefore
// come out unprefixed (/giltza.svg) and 404 on the GitHub Pages host
// before hydration fixes them. This shim adds one fallback: when no DOM
// base is available (prerender), use import.meta.env.BASE_URL normalized
// to a single leading prefix ("/giltza" in the demo build). When a
// <base> tag is present (always in the browser, demo layout included)
// behavior is byte-identical to production.

function fallbackBase(): string {
  const raw = import.meta.env.BASE_URL || "/";
  return raw === "/" ? "" : raw.replace(/\/+$/, "");
}

export function ingressBase(): string {
  if (typeof document !== "undefined") {
    const base = document.querySelector("base")?.getAttribute("href") ?? "";
    if (base && base !== "/") return base.endsWith("/") ? base.slice(0, -1) : base;
    if (base === "/") return "";
    return fallbackBase();
  }
  return fallbackBase();
}

export function apiUrl(path: string): string {
  const p = path.startsWith("/") ? path : `/${path}`;
  return `${ingressBase()}${p}`;
}

export function guestUrl(slug: string, externalBase?: string | null): string {
  if (externalBase) return `${externalBase}/guest/${slug}`;
  return `${window.location.origin}${apiUrl(`/guest/${slug}`)}`;
}
