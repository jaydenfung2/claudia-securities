import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
// Registers the desktop app's native network layer (doc 12). Does nothing in a browser.
import "@shared/platform/native";
import "@shared/ui/base.css";
import { applyTheme, useThemeStore } from "@shared/theme";
import { App } from "./App";

applyTheme(useThemeStore.getState().name);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
