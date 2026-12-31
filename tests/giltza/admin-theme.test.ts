import { describe, expect, it } from "bun:test";

/**
 * Admin colour themes (Ajustes → Apariencia): allowlist + normalization.
 * The default is the redesign's original sage palette; any unknown or
 * missing stored id must fall back to it without breaking the console.
 */
describe("admin-theme allowlist", () => {
  it("includes the redesign's sage palette as the default", async () => {
    const { ADMIN_THEME_IDS, DEFAULT_ADMIN_THEME } = await import("@/shared/admin-theme");
    expect(DEFAULT_ADMIN_THEME).toBe("sage");
    expect(ADMIN_THEME_IDS).toContain("sage");
    expect(ADMIN_THEME_IDS.length).toBeGreaterThanOrEqual(4);
  });

  it("isValidAdminTheme accepts only known ids", async () => {
    const { isValidAdminTheme, ADMIN_THEME_IDS } = await import("@/shared/admin-theme");
    for (const id of ADMIN_THEME_IDS) expect(isValidAdminTheme(id)).toBe(true);
    expect(isValidAdminTheme("bogus-xyz")).toBe(false);
    expect(isValidAdminTheme("Ocean")).toBe(false);
    expect(isValidAdminTheme("")).toBe(false);
    expect(isValidAdminTheme(null)).toBe(false);
    expect(isValidAdminTheme(undefined)).toBe(false);
    expect(isValidAdminTheme(42)).toBe(false);
  });

  it("normalizeAdminTheme falls back to sage for unknown ids", async () => {
    const { normalizeAdminTheme } = await import("@/shared/admin-theme");
    expect(normalizeAdminTheme("ocean")).toBe("ocean");
    expect(normalizeAdminTheme("violet")).toBe("violet");
    expect(normalizeAdminTheme("bogus-xyz")).toBe("sage");
    expect(normalizeAdminTheme("")).toBe("sage");
    expect(normalizeAdminTheme(null)).toBe("sage");
    expect(normalizeAdminTheme(undefined)).toBe("sage");
  });
});
