import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Vitest sets VITEST; the Cloudflare plugin must not start a Worker runtime for tests.
const underVitest = !!process.env["VITEST"];

// Identifies this build: git short sha plus build time. Open windows compare it with /api/meta.
function makeBuildId(): string {
  if (underVitest) return "test-build";
  let sha = "nogit";
  try {
    sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || sha;
  } catch {
    // Not a git checkout: keep the fallback.
  }
  return `${sha}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 13)}`;
}

export default defineConfig({
  define: { __BUILD_ID__: JSON.stringify(makeBuildId()) },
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
