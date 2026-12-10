import { describe, expect, it } from "vitest";
import { TOKEN_NAMES, themes, type ThemeName } from "./themes";
import { applyTheme, tokenToCssVar } from "./applyTheme";
import { contrastRatio } from "./contrast";

const names = Object.keys(themes) as ThemeName[];

describe("themes", () => {
  it.each(names)("%s has every token as a hex colour", (n) => {
    for (const t of TOKEN_NAMES) {
      expect(themes[n][t], `${n}.${t}`).toMatch(/^#[0-9A-F]{6}$/);
    }
  });

  it.each(names)("%s text and textMuted reach 4.5:1 on bg and surface", (n) => {
    const th = themes[n];
    for (const fg of ["text", "textMuted"] as const) {
      for (const bg of ["bg", "surface"] as const) {
        expect(contrastRatio(th[fg], th[bg]), `${n} ${fg} on ${bg}`).toBeGreaterThanOrEqual(4.5);
      }
    }
  });
});

describe("contrastRatio", () => {
  it("black on white is 21", () => {
    expect(contrastRatio("#000000", "#FFFFFF")).toBeCloseTo(21, 5);
  });
});

describe("applyTheme", () => {
  it("maps tokens to css vars", () => {
    expect(tokenToCssVar("textMuted")).toBe("--color-text-muted");
    expect(tokenToCssVar("link1")).toBe("--color-link1");
    expect(tokenToCssVar("accentSoft")).toBe("--color-accent-soft");
  });

  it("sets all vars and data-theme", () => {
    const root = document.createElement("div");
    applyTheme("dark", root);
    expect(root.getAttribute("data-theme")).toBe("dark");
    for (const t of TOKEN_NAMES) {
      expect(root.style.getPropertyValue(tokenToCssVar(t)).toLowerCase()).toBe(
        themes.dark[t].toLowerCase(),
      );
    }
  });
});
