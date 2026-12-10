import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

export default defineConfig({
  root: "shell",
  publicDir: false,
  plugins: [react()],
  resolve: {
    alias: {
      "@shared": r("./shared"),
      "@shell": r("./shell"),
      "@features": r("./features"),
    },
  },
  build: { outDir: r("./dist"), emptyOutDir: true },
  test: {
    root: ".",
    globals: true,
    environment: "jsdom",
    include: ["{shell,shared,features,core}/**/*.test.{ts,tsx}"],
  },
});
