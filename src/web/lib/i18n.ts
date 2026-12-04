import { ref } from "vue";
import es from "../i18n/es.json";
import en from "../i18n/en.json";

export type Lang = "es" | "en";

const dicts: Record<Lang, Record<string, string>> = { es, en };

function initialLang(): Lang {
  try {
    const m = document.cookie.match(/(?:^|;\s*)lang=(es|en)/);
    if (m?.[1] === "en" || m?.[1] === "es") return m[1];
  } catch {
    /* cookies unavailable (SSR): fall through to the default. */
  }
  return "es";
}

// Module-level: shared across every component using the composable.
const lang = ref<Lang>(typeof document !== "undefined" ? initialLang() : "es");

function interpolate(template: string, vars?: Record<string, string | number>): string {
  if (!vars) return template;
  return template.replace(/\{(\w+)\}/g, (m, key: string) => {
    const v = vars[key];
    return v === undefined ? m : String(v);
  });
}

/**
 * Minimal reactive i18n (no external deps). Language comes from the `lang`
 * cookie (`es` default) and can be toggled from the UI; `t()` falls back
 * to Spanish and then to the key itself.
 */
export function useI18n() {
  const t = (key: string, vars?: Record<string, string | number>): string => {
    const template = dicts[lang.value]?.[key] ?? dicts.es[key] ?? key;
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
