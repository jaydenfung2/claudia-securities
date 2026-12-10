import { StrictMode } from "react";
import { createRoot } from "react-dom/client";
import "@shared/ui/base.css";
import { applyTheme, useThemeStore } from "@shared/theme";
import { App } from "./App";

applyTheme(useThemeStore.getState().name);

createRoot(document.getElementById("root")!).render(
  <StrictMode>
    <App />
  </StrictMode>,
);
