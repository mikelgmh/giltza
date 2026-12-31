/**
 * Admin console colour themes (Ajustes → Apariencia). Pure allowlist +
 * normalization shared by the setup API (validation/persistence), the SSR
 * shell (no-flash `data-theme` attribute) and the console client (live
 * application). `sage` is the redesign's original palette and the default:
 * unknown or missing values always fall back to it.
 */
export const ADMIN_THEME_IDS = ["sage", "ocean", "violet", "lagoon", "amber"] as const;

export type AdminThemeId = (typeof ADMIN_THEME_IDS)[number];

export const DEFAULT_ADMIN_THEME: AdminThemeId = "sage";

export function isValidAdminTheme(value: unknown): value is AdminThemeId {
  return typeof value === "string" && (ADMIN_THEME_IDS as readonly string[]).includes(value);
}

export function normalizeAdminTheme(value: string | null | undefined): AdminThemeId {
  return isValidAdminTheme(value) ? value : DEFAULT_ADMIN_THEME;
}
