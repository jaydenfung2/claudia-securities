import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Vitest sets VITEST; the Cloudflare plugin must not start a Worker runtime for tests.
const underVitest = !!process.env["VITEST"];

export default defineConfig({
  root: "shell",
  publicDir: false,
  plugins: [react(), ...(underVitest ? [] : [cloudflare({ configPath: r("./wrangler.jsonc"), persistState: { path: r("./.wrangler/state") } })])],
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
    include: ["{shell,shared,features,core,worker}/**/*.test.{ts,tsx}"],
  },
});
