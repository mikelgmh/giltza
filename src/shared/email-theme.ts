import { normalizeAdminTheme, type AdminThemeId } from "./admin-theme";

/**
 * Email palette derived from the admin-selected console theme
 * (`admin_theme` config key: sage|ocean|violet|lagoon|amber).
 *
 * There is no runtime Material You / tonal-palette generator in this
 * codebase: the console themes are fixed light (and dark) CSS variable
 * blocks in `src/web/styles/giltza.css` keyed off `:root[data-theme=…]`
 * (`sage` is the `:root` base, the others override it). This module ports
 * those exact LIGHT values server-side per theme id so the emails use the
 * same palette the admin picked — never the templates' original hardcoded
 * Material purple. Keep in sync with the light blocks in giltza.css.
 */
export interface EmailPalette {
  background: string;
  foreground: string;
  card: string;
  primary: string;
  onPrimary: string;
  secondary: string;
  muted: string;
  mutedForeground: string;
  border: string;
  sageDeep: string;
}

const PALETTES: Record<AdminThemeId, EmailPalette> = {
  sage: {
    background: "#f8f8f1",
    foreground: "#262d20",
    card: "#fefffc",
    primary: "#3c5126",
    onPrimary: "#fcfcf5",
    secondary: "#dbe5c8",
    muted: "#eeefe5",
    mutedForeground: "#636559",
    border: "#e0e1d3",
    sageDeep: "#c3d6ac",
  },
  ocean: {
    background: "#f2f9fc",
    foreground: "#212b36",
    card: "#fcffff",
    primary: "#2a4b6d",
    onPrimary: "#f5fdff",
    secondary: "#cae4f9",
    muted: "#e6f0f5",
    mutedForeground: "#5a656c",
    border: "#d4e2e9",
    sageDeep: "#afd2f4",
  },
  violet: {
    background: "#f4f7fe",
    foreground: "#292836",
    card: "#fdfeff",
    primary: "#45436d",
    onPrimary: "#f8fcff",
    secondary: "#d9defb",
    muted: "#eaeef7",
    mutedForeground: "#5f636e",
    border: "#dae0ec",
    sageDeep: "#c7caf5",
  },
  lagoon: {
    background: "#f2faf7",
    foreground: "#1b2e2e",
    card: "#fcfffe",
    primary: "#005555",
    onPrimary: "#f5fefb",
    secondary: "#c3e9e5",
    muted: "#e6f1ee",
    mutedForeground: "#596764",
    border: "#d4e4df",
    sageDeep: "#a0dbd8",
  },
  amber: {
    background: "#fdf6f2",
    foreground: "#31281c",
    card: "#fffefd",
    primary: "#5f4318",
    onPrimary: "#fffaf6",
    secondary: "#f3dcc5",
    muted: "#f5ece6",
    mutedForeground: "#6b6159",
    border: "#eaddd5",
    sageDeep: "#e7c8a3",
  },
};

export function getEmailPalette(theme: string | null | undefined): EmailPalette {
  return PALETTES[normalizeAdminTheme(theme)];
}
