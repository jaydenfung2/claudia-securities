import { create } from "zustand";
import { applyTheme } from "./applyTheme";
import { defaultTheme, type ThemeName } from "./themes";

interface ThemeState {
  name: ThemeName;
  setTheme: (name: ThemeName) => void;
}

export const useThemeStore = create<ThemeState>()((set) => ({
  name: defaultTheme,
  setTheme: (name) => {
    applyTheme(name);
    set({ name });
  },
}));
