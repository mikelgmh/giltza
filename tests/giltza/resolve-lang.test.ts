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

  it("falls back to English for any other browser language", () => {
    for (const nav of ["en", "en-US", "en-GB", "EN-us", "fr", "de", "eu", "", null, undefined]) {
      expect(resolveInitialLang(null, nav)).toBe("en");
      expect(resolveInitialLang(undefined, nav)).toBe("en");
    }
  });

  it("ignores an invalid cookie value and uses the browser language", () => {
    expect(resolveInitialLang("fr", "es-ES")).toBe("es");
    expect(resolveInitialLang("fr", "en-US")).toBe("en");
    expect(resolveInitialLang("", "es-ES")).toBe("es");
  });
});
