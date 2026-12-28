import { describe, it, expect } from "bun:test";
import { resolveInitialLang } from "@/web/lib/i18n";

describe("resolveInitialLang", () => {
  it("prefers the explicit lang cookie over the browser language", () => {
    expect(resolveInitialLang("en", "es-ES")).toBe("en");
    expect(resolveInitialLang("es", "en-US")).toBe("es");
  });

  it("maps es* browser languages to Spanish", () => {
    for (const nav of ["es", "es-ES", "es-MX", "ES-es"]) {
      expect(resolveInitialLang(null, nav)).toBe("es");
      expect(resolveInitialLang(undefined, nav)).toBe("es");
    }
  });

  it("maps other supported browser languages to their language", () => {
    const cases: Array<[string, string]> = [
      ["pt", "pt"], ["pt-BR", "pt"], ["it-IT", "it"], ["fr", "fr"], ["fr-FR", "fr"],
      ["de", "de"], ["de-DE", "de"], ["eu", "eu"], ["eu-ES", "eu"],
      ["zh", "zh"], ["zh-Hans-CN", "zh"], ["ja", "ja"], ["ja-JP", "ja"],
    ];
    for (const [nav, expected] of cases) {
      expect(resolveInitialLang(null, nav)).toBe(expected);
    }
  });

  it("accepts the new languages as explicit cookie values", () => {
    expect(resolveInitialLang("pt", "es-ES")).toBe("pt");
    expect(resolveInitialLang("zh", "en-US")).toBe("zh");
    expect(resolveInitialLang("ja", null)).toBe("ja");
  });

  it("falls back to English for any other browser language", () => {
    for (const nav of ["en", "en-US", "en-GB", "EN-us", "ko", "xx", "", null, undefined]) {
      expect(resolveInitialLang(null, nav)).toBe("en");
      expect(resolveInitialLang(undefined, nav)).toBe("en");
    }
  });

  it("ignores an invalid cookie value and uses the browser language", () => {
    expect(resolveInitialLang("fr", "es-ES")).toBe("fr");
    expect(resolveInitialLang("xx", "en-US")).toBe("en");
    expect(resolveInitialLang("", "es-ES")).toBe("es");
  });
});
