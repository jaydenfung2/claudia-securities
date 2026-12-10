export const TOKEN_NAMES = [
  "bg",
  "surface",
  "border",
  "text",
  "textMuted",
  "accent",
  "accentSoft",
  "up",
  "down",
  "stale",
  "link1",
  "link2",
  "link3",
  "link4",
  "chart1",
  "chart2",
  "chart3",
  "chart4",
] as const;

export type TokenName = (typeof TOKEN_NAMES)[number];
export type ThemeTokens = Record<TokenName, string>;

export const themes = {
  light: {
    bg: "#FFFFFF",
    surface: "#F5F5F5",
    border: "#E0E0E0",
    text: "#000000",
    textMuted: "#6B6B6B",
    accent: "#0A5BFF",
    accentSoft: "#E6EEFF",
    up: "#0A8F3C",
    down: "#D11A2A",
    stale: "#9E9E9E",
    link1: "#0A5BFF",
    link2: "#4D86FF",
    link3: "#7FA6FF",
    link4: "#002E8A",
    chart1: "#0A5BFF",
    chart2: "#000000",
    chart3: "#7FA6FF",
    chart4: "#9E9E9E",
  },
  dark: {
    bg: "#000000",
    surface: "#111111",
    border: "#2A2A2A",
    text: "#FFFFFF",
    textMuted: "#A0A0A0",
    accent: "#3D7DFF",
    accentSoft: "#0D1F44",
    up: "#2FBF5B",
    down: "#FF4D5A",
    stale: "#6B6B6B",
    link1: "#3D7DFF",
    link2: "#6E9DFF",
    link3: "#A3C1FF",
    link4: "#1F4FCC",
    chart1: "#3D7DFF",
    chart2: "#FFFFFF",
    chart3: "#A3C1FF",
    chart4: "#6B6B6B",
  },
} satisfies Record<string, ThemeTokens>;

export type ThemeName = keyof typeof themes;
export const defaultTheme: ThemeName = "light";
