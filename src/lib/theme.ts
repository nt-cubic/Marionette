import { t } from "./i18n";

/** Themes kept in the app: 浅夜 (dim, the default) and 纯白 (white). */
export const THEME_MODES = ["dim", "white"] as const;

export type ThemeMode = (typeof THEME_MODES)[number];

/** Localized theme name (see locales/parts/theme.*). */
export function themeLabel(theme: ThemeMode): string {
  return t(`theme.${theme}` as const);
}

export const DEFAULT_THEME: ThemeMode = "dim";

export function nextTheme(current: ThemeMode): ThemeMode {
  const index = THEME_MODES.indexOf(current);
  return THEME_MODES[(index + 1) % THEME_MODES.length]!;
}

export { migrateStored, resolveAttrs, resolveTheme, useAppearance } from "./appearance";
export type { Style, Scheme, Appearance, ResolvedAttrs, AppearanceApi } from "./appearance";
