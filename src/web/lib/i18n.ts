import { ref } from "vue";
import es from "../i18n/es.json";
import en from "../i18n/en.json";
import pt from "../i18n/pt.json";
import it from "../i18n/it.json";
import fr from "../i18n/fr.json";
import de from "../i18n/de.json";
import eu from "../i18n/eu.json";
import zh from "../i18n/zh.json";
import ja from "../i18n/ja.json";

export type Lang = "es" | "en" | "pt" | "it" | "fr" | "de" | "eu" | "zh" | "ja";

export const SUPPORTED_LANGS: Lang[] = ["es", "en", "pt", "it", "fr", "de", "eu", "zh", "ja"];

/** Native names for the language selector (no i18n needed: endonyms). */
export const LANGUAGE_OPTIONS: Array<{ code: Lang; label: string }> = [
  { code: "es", label: "Español" },
  { code: "en", label: "English" },
  { code: "pt", label: "Português" },
  { code: "it", label: "Italiano" },
  { code: "fr", label: "Français" },
  { code: "de", label: "Deutsch" },
  { code: "eu", label: "Euskara" },
  { code: "zh", label: "中文" },
  { code: "ja", label: "日本語" },
];

const dicts: Record<Lang, Record<string, string>> = { es, en, pt, it, fr, de, eu, zh, ja };

export function isSupportedLang(value: string | null | undefined): value is Lang {
  return typeof value === "string" && (SUPPORTED_LANGS as string[]).includes(value);
}

/**
 * Pure resolver for the initial language (tested in `tests/giltza/`):
 * explicit `lang` cookie wins; otherwise the browser language's primary
 * subtag decides when supported (`es-ES` → es, `pt-BR` → pt, …) and
 * anything else falls back to English.
 */
export function resolveInitialLang(
  cookie: string | null | undefined,
  navigatorLang: string | null | undefined,
): Lang {
  if (isSupportedLang(cookie)) return cookie;
  if (typeof navigatorLang === "string") {
    const primary = navigatorLang.toLowerCase().split(/[-_]/)[0];
    if (isSupportedLang(primary)) return primary;
  }
  return "en";
}

function readCookieLang(): string | null {
  try {
    const m = document.cookie.match(/(?:^|;\s*)lang=(es|en|pt|it|fr|de|eu|zh|ja)(?:;|$)/);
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
 * cookie (browser-language detection, English default) and can be changed
 * from the UI; `t()` falls back to English and then to the key itself.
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
  const toggleLang = (): void => {
    const idx = SUPPORTED_LANGS.indexOf(lang.value);
    setLang(SUPPORTED_LANGS[(idx + 1) % SUPPORTED_LANGS.length] ?? "en");
  };
  return { lang, t, setLang, toggleLang };
}
