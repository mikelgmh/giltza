import { describe, it, expect } from "bun:test";
import { resolveInitialLang } from "@/web/lib/i18n";

describe("resolveInitialLang", () => {
  it("prefers the explicit lang cookie over the browser language", () => {
    expect(resolveInitialLang("en", "es-ES")).toBe("en");
    expect(resolveInitialLang("es", "en-US")).toBe("es");
  });

  it("maps en* browser languages to English", () => {
    for (const nav of ["en", "en-US", "en-GB", "EN-us"]) {
      expect(resolveInitialLang(null, nav)).toBe("en");
      expect(resolveInitialLang(undefined, nav)).toBe("en");
    }
  });

  it("falls back to Spanish for any other browser language", () => {
    for (const nav of ["es", "es-ES", "fr", "de", "eu", "", null, undefined]) {
      expect(resolveInitialLang(null, nav)).toBe("es");
      expect(resolveInitialLang(undefined, nav)).toBe("es");
    }
  });

  it("ignores an invalid cookie value and uses the browser language", () => {
    expect(resolveInitialLang("fr", "en-US")).toBe("en");
    expect(resolveInitialLang("fr", "es-ES")).toBe("es");
    expect(resolveInitialLang("", "en-US")).toBe("en");
  });
});
