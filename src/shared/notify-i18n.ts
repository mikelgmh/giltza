import es from "@/web/i18n/es.json";
import en from "@/web/i18n/en.json";
import pt from "@/web/i18n/pt.json";
import it from "@/web/i18n/it.json";
import fr from "@/web/i18n/fr.json";
import de from "@/web/i18n/de.json";
import eu from "@/web/i18n/eu.json";
import zh from "@/web/i18n/zh.json";
import ja from "@/web/i18n/ja.json";

/**
 * Server-side i18n for admin notifications, backed by the SAME web
 * catalogs (`src/web/i18n/*.json`) the console/guest pages use — no
 * duplicated string tables. There is no language stored on guests,
 * open requests or instance config (checked: `guests`/`open_requests`
 * schemas and `setup.ts` carry no lang setting), and the web UI keeps
 * its choice only in the browser (`lang` cookie, written by
 * `src/web/lib/i18n.ts` with `path=/`, plus `navigator.language`).
 * So the language signal available at request-creation time is the
 * creating browser's own headers, resolved with the same precedence
 * as the web `resolveInitialLang` (cookie > browser language >
 * default). Unknown/unsupported values fall back to English — the
 * web default (`resolveInitialLang` / `t()` fallback) — never to a
 * hardcoded language.
 */
export type NotifyLang = "es" | "en" | "pt" | "it" | "fr" | "de" | "eu" | "zh" | "ja";

export const NOTIFY_LANGS: NotifyLang[] = ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"];

/** Web default locale (see `resolveInitialLang` in src/web/lib/i18n.ts). */
export const NOTIFY_DEFAULT_LANG: NotifyLang = "en";

const catalogs: Record<NotifyLang, Record<string, string>> = {
  es: es as Record<string, string>,
  en: en as Record<string, string>,
  pt: pt as Record<string, string>,
  it: it as Record<string, string>,
  fr: fr as Record<string, string>,
  de: de as Record<string, string>,
  eu: eu as Record<string, string>,
  zh: zh as Record<string, string>,
  ja: ja as Record<string, string>,
};

export function isNotifyLang(value: unknown): value is NotifyLang {
  return typeof value === "string" && (NOTIFY_LANGS as string[]).includes(value);
}

/** Primary-subtag resolution (`de-DE` → `de`, `pt_BR` → `pt`); unsupported/missing → default. */
export function resolveNotifyLang(value: string | null | undefined): NotifyLang {
  if (typeof value !== "string" || value.trim() === "") return NOTIFY_DEFAULT_LANG;
  const primary = value.trim().toLowerCase().split(/[-_]/)[0] ?? "";
  return isNotifyLang(primary) ? primary : NOTIFY_DEFAULT_LANG;
}

function langFromCookieHeader(cookie: string | null): NotifyLang | null {
  if (!cookie) return null;
  const match = /(?:^|;\s*)lang=([^;]*)/.exec(cookie);
  if (!match?.[1]) return null;
  let raw = match[1].trim();
  try {
    raw = decodeURIComponent(raw);
  } catch {
    /* keep the raw value; resolution below rejects anything unsupported */
  }
  const primary = raw.toLowerCase().split(/[-_]/)[0] ?? "";
  return isNotifyLang(primary) ? primary : null;
}

function langFromAcceptLanguage(header: string | null): NotifyLang | null {
  if (!header) return null;
  // Entries are ordered by preference (`de-DE,de;q=0.9,en;q=0.8`); take
  // the first whose primary subtag is supported.
  for (const entry of header.split(",")) {
    const tag = entry.split(";")[0]?.trim() ?? "";
    if (!tag || tag === "*") continue;
    const primary = tag.toLowerCase().split(/[-_]/)[0] ?? "";
    if (isNotifyLang(primary)) return primary;
  }
  return null;
}

/**
 * Language of the browser creating an open request, from its headers:
 * the `lang` cookie the web UI set (same signal the guest page itself
 * rendered with), else `Accept-Language`, else the default locale.
 */
export function resolveRequestNotifyLang(headers: { get(name: string): string | null }): NotifyLang {
  return (
    langFromCookieHeader(headers.get("cookie")) ??
    langFromAcceptLanguage(headers.get("accept-language")) ??
    NOTIFY_DEFAULT_LANG
  );
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = vars[key];
    return v === undefined ? m : String(v);
  });
}

/**
 * Translate a notification key in `lang` (any string; resolved to a
 * supported locale with English fallback, mirroring the web `t()`:
 * locale catalog → English catalog → the key itself).
 */
export function notifyT(lang: string | null | undefined, key: string, vars?: Record<string, string | number>): string {
  const resolved = resolveNotifyLang(lang);
  const template = catalogs[resolved][key] ?? catalogs.en[key] ?? key;
  return interpolate(template, vars);
}
