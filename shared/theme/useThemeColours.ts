import { useThemeStore } from "./themeStore";
import { themes, type ThemeTokens } from "./themes";

/** Active theme's token values, for chart libraries that need raw colours. */
export function useThemeColours(): ThemeTokens {
  const name = useThemeStore((s) => s.name);
  return themes[name];
}
