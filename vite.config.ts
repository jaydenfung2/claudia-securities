import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Plugin, ProxyOptions } from "vite";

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

// --- Dev proxy for outside sources (browser development only; the app uses its native layer) ---

/** KEY=VALUE lines from .dev.vars. Real environment variables win. Values are never logged. */
function devVars(): Record<string, string> {
  const out: Record<string, string> = {};
  const file = r("./.dev.vars");
  if (existsSync(file)) {
    for (const line of readFileSync(file, "utf8").split(/\r?\n/)) {
      const m = /^\s*([A-Z0-9_]+)\s*=\s*(.*?)\s*$/.exec(line);
      if (m?.[1] && !line.trim().startsWith("#")) out[m[1]] = (m[2] ?? "").replace(/^(["'])(.*)\1$/, "$2");
    }
  }
  return out;
}

const EXTERNAL_BASES = {
  "sec-data": "https://data.sec.gov",
  "sec-www": "https://www.sec.gov",
  twelvedata: "https://api.twelvedata.com",
  nasdaqtrader: "https://www.nasdaqtrader.com",
  "polymarket-gamma": "https://gamma-api.polymarket.com",
  "polymarket-clob": "https://clob.polymarket.com",
  "polymarket-data": "https://data-api.polymarket.com",
  cboe: "https://cdn-api.cboe.com",
  "nasdaq-api": "https://api.nasdaq.com",
  "google-news": "https://news.google.com",
  treasury: "https://home.treasury.gov",
  fiscaldata: "https://api.fiscaldata.treasury.gov",
  fred: "https://api.stlouisfed.org",
} as const;

function externalProxy(): Record<string, ProxyOptions> {
  const vars = { ...devVars(), ...process.env };
  const contact = vars["SEC_CONTACT_EMAIL"] || vars["DEV_USER_EMAIL"] || "";
  const apiKey = vars["TWELVE_DATA_API_KEY"] || "";
  const fredKey = vars["FRED_API_KEY"] || "";
  const proxies: Record<string, ProxyOptions> = {};
  for (const [source, target] of Object.entries(EXTERNAL_BASES)) {
    const prefix = `/ext/${source}`;
    proxies[prefix] = {
      target,
      changeOrigin: true,
      secure: true,
      rewrite: (path) => {
        const rest = path.slice(prefix.length) || "/";
        if (source !== "twelvedata" && source !== "fred") return rest;
        const param = source === "fred" ? "api_key" : "apikey";
        const key = source === "fred" ? fredKey : apiKey;
        const [p, q = ""] = rest.split("?");
        const re = new RegExp(`^${param}=`, "i");
        const kept = q.split("&").filter((kv) => kv && !re.test(kv));
        if (key) kept.push(`${param}=${encodeURIComponent(key)}`);
        return kept.length ? `${p}?${kept.join("&")}` : (p ?? "/");
      },
      configure: (proxy) => {
        proxy.on("proxyReq", (proxyReq) => {
          proxyReq.removeHeader("cookie");
          if (source === "sec-data" || source === "sec-www") {
            proxyReq.setHeader("User-Agent", `Claudia Securities ${contact || "set-SEC_CONTACT_EMAIL-in-.dev.vars"}`);
            for (const h of ["referer", "origin", "sec-ch-ua", "sec-ch-ua-mobile", "sec-ch-ua-platform", "sec-fetch-site", "sec-fetch-mode", "sec-fetch-dest"]) {
              proxyReq.removeHeader(h);
            }
          } else if (source === "cboe") {
            proxyReq.setHeader("Referer", "https://www.cboe.com/");
            proxyReq.setHeader("Accept", "application/json");
            proxyReq.removeHeader("origin");
          } else if (source === "nasdaq-api") {
            proxyReq.setHeader(
              "User-Agent",
              "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
            );
            proxyReq.setHeader("Accept", "application/json, text/plain, */*");
            proxyReq.setHeader("Accept-Language", "en-US,en;q=0.9");
            proxyReq.setHeader("Accept-Encoding", "gzip, deflate, br");
            proxyReq.setHeader("Sec-Fetch-Mode", "cors");
            proxyReq.removeHeader("origin");
            proxyReq.removeHeader("referer");
          }
        });
        proxy.on("error", (err) => {
          // Error text can contain the request URL, which holds keys for twelvedata/fred.
          console.warn(`[ext/${source}] ${String(err.message).replace(/(apikey|api_key)=[^&\s)"']*/gi, "$1=***")}`);
        });
      },
    };
  }
  return proxies;
}

/** Serves desktop/ui at /desktop-ui/ so the Settings window works under `tauri dev`. */
function desktopUiDev(): Plugin {
  const types: Record<string, string> = { ".html": "text/html", ".js": "text/javascript", ".css": "text/css" };
  return {
    name: "desktop-ui-dev",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/desktop-ui", (req, res, next) => {
        const name = (req.url ?? "/").split("?")[0]!.replace(/^\/+$/, "/index.html");
        if (!/^\/[\w.-]+$/.test(name)) return next();
        const file = r(`./desktop/ui${name}`);
        if (!existsSync(file)) return next();
        res.setHeader("Content-Type", types[extname(file)] ?? "application/octet-stream");
        res.end(readFileSync(file));
      });
    },
  };
}

const runtimeVars = { ...devVars(), ...process.env };

export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(makeBuildId()),
    __DEV_HAS_FRED__: JSON.stringify(Boolean(runtimeVars["FRED_API_KEY"])),
  },
  root: "shell",
  publicDir: false,
  plugins: [react(), desktopUiDev(), ...(underVitest ? [] : [cloudflare({ configPath: r("./wrangler.jsonc"), persistState: { path: r("./.wrangler/state") } })])],
  resolve: {
    alias: {
      "@shared": r("./shared"),
      "@shell": r("./shell"),
      "@features": r("./features"),
    },
  },
  server: { proxy: externalProxy() },
  build: { outDir: r("./dist"), emptyOutDir: true },
  test: {
    root: ".",
    globals: true,
    environment: "jsdom",
    include: ["{shell,shared,features,core,worker,scripts}/**/*.test.{ts,tsx}"],
  },
});
