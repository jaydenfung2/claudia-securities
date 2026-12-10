import { TOKEN_NAMES, themes, type ThemeName, type TokenName } from "./themes";

/** textMuted -> --color-text-muted, link1 -> --color-link1 */
export function tokenToCssVar(token: TokenName | string): string {
  return `--color-${token.replace(/[A-Z]/g, (c) => `-${c.toLowerCase()}`)}`;
}

export function applyTheme(
  name: ThemeName,
  root: HTMLElement = document.documentElement,
): void {
  const tokens = themes[name];
  for (const token of TOKEN_NAMES) {
    root.style.setProperty(tokenToCssVar(token), tokens[token]);
  }
  root.setAttribute("data-theme", name);
}
