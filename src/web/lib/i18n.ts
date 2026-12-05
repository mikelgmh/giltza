import { ref } from "vue";
import es from "../i18n/es.json";
import en from "../i18n/en.json";

export type Lang = "es" | "en";

const dicts: Record<Lang, Record<string, string>> = { es, en };

/**
 * Pure resolver for the initial language (tested in `tests/giltza/`):
 * explicit `lang` cookie wins; otherwise the browser language decides
 * (`es*` → Spanish, anything else → English, the default).
 */
export function resolveInitialLang(
  cookie: string | null | undefined,
  navigatorLang: string | null | undefined,
): Lang {
  if (cookie === "en" || cookie === "es") return cookie;
  if (typeof navigatorLang === "string" && navigatorLang.toLowerCase().startsWith("es")) return "es";
  return "en";
}

function readCookieLang(): string | null {
  try {
    const m = document.cookie.match(/(?:^|;\s*)lang=(es|en)/);
    return m?.[1] ?? null;
  } catch {
    return null; /* cookies unavailable (SSR): fall through to the default. */
  }
}

function readNavigatorLang(): string | null {
  try {
    return typeof navigator !== "undefined" ? (navigator.language ?? null) : null;
  } catch {
    return null;
  }
}

function initialLang(): Lang {
  try {
    return resolveInitialLang(readCookieLang(), readNavigatorLang());
  } catch {
    return "en"; /* non-DOM environment: fall through to the default. */
  }
}

// Module-level: shared across every component using the composable.
const lang = ref<Lang>(typeof document !== "undefined" ? initialLang() : "en");

try {
  if (typeof document !== "undefined") document.documentElement.lang = lang.value;
} catch {
  /* non-DOM environment: keep in-memory value only. */
}

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = vars[key];
    return v === undefined ? m : String(v);
  });
}

/**
 * Minimal reactive i18n (no external deps). Language comes from the `lang`
 * cookie (`en` default) and can be toggled from the UI; `t()` falls back
 * to English and then to the key itself.
 */
export function useI18n() {
  const t = (key: string, vars?: Record<string, string | number>): string => {
    const template = dicts[lang.value]?.[key] ?? dicts.en[key] ?? key;
    return interpolate(template, vars);
  };
  const setLang = (next: Lang): void => {
    lang.value = next;
    try {
      document.cookie = `lang=${next};path=/;max-age=31536000;SameSite=Lax`;
      document.documentElement.lang = next;
    } catch {
      /* non-DOM environment: keep in-memory value only. */
    }
  };
  const toggleLang = (): void => setLang(lang.value === "es" ? "en" : "es");
  return { lang, t, setLang, toggleLang };
}
