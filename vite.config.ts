import { defineConfig } from "vitest/config";
import react from "@vitejs/plugin-react";
import { cloudflare } from "@cloudflare/vite-plugin";
import { fileURLToPath } from "node:url";
import { execSync } from "node:child_process";
import { existsSync, readFileSync } from "node:fs";
import { extname } from "node:path";
import type { Plugin, ProxyOptions } from "vite";
import { resolveGitBranch } from "./shared/build/channel.ts";

const r = (p: string) => fileURLToPath(new URL(p, import.meta.url));

// Vitest sets VITEST; the Cloudflare plugin must not start a Worker runtime for tests.
const underVitest = !!process.env["VITEST"];
const desktopClientOnly = process.env["CLAUDIA_DESKTOP_CLIENT_ONLY"] === "1";

// Identifies this build: git short sha plus build time. Open windows compare it with /api/meta.
function makeBuildId(gitCommit?: string): string {
  if (underVitest) return "test-build";
  let sha = gitCommit && gitCommit !== "" ? gitCommit : "nogit";
  if (sha === "nogit") {
    try {
      sha = execSync("git rev-parse --short HEAD", { stdio: ["ignore", "pipe", "ignore"] }).toString().trim() || sha;
    } catch {
      // Not a git checkout: keep the fallback.
    }
  }
  return `${sha}-${new Date().toISOString().replace(/[-:]/g, "").slice(0, 13)}`;
}

function readPackageVersion(): string {
  try {
    const raw = readFileSync(r("./package.json"), "utf8");
    const parsed = JSON.parse(raw) as { version?: unknown };
    return typeof parsed.version === "string" && parsed.version.trim() ? parsed.version.trim() : "0.0.0";
  } catch {
    return "0.0.0";
  }
}

interface GitCommitLine {
  sha: string;
  date: string;
  subject: string;
}

interface GitBuildInfo {
  branch: string;
  commit: string;
  mainCommit: string | null;
  aheadOfMain: GitCommitLine[];
}

function runGit(cmd: string): string | null {
  try {
    return execSync(cmd, { stdio: ["ignore", "pipe", "ignore"] }).toString().trim();
  } catch {
    return null;
  }
}

function parseGitLog(raw: string | null): GitCommitLine[] {
  if (!raw) return [];
  return raw
    .split(/\r?\n/)
    .map((line) => {
      const [sha = "", date = "", ...rest] = line.split("\t");
      return { sha: sha.trim(), date: date.trim(), subject: rest.join("\t").trim() };
    })
    .filter((c) => c.sha !== "");
}

function makeGitInfo(): GitBuildInfo {
  if (underVitest) {
    return {
      branch: "experimental",
      commit: "testsha",
      mainCommit: "mainsha",
      aheadOfMain: [{ sha: "exp1234", date: "2026-12-31", subject: "feat: sample experimental commit" }],
    };
  }
  const branch = resolveGitBranch(runGit("git rev-parse --abbrev-ref HEAD"), process.env);
  const commit = runGit("git rev-parse --short HEAD") || "nogit";
  let mainRef: string | null = null;
  let mainCommit = runGit("git rev-parse --short main");
  if (mainCommit) {
    mainRef = "main";
  } else {
    mainCommit = runGit("git rev-parse --short origin/main");
    if (mainCommit) mainRef = "origin/main";
  }
  const isStableChannel = process.env["CLAUDIA_BUILD_CHANNEL"] === "stable";
  if (isStableChannel) {
    return { branch: "main", commit, mainCommit: mainCommit ?? commit, aheadOfMain: [] };
  }
  const aheadOfMain = mainRef
    ? parseGitLog(runGit(`git log ${mainRef}..HEAD --pretty=format:%h%x09%cs%x09%s -n 30`))
    : [];
  return { branch, commit, mainCommit: mainCommit ?? (branch === "main" ? commit : null), aheadOfMain };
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
  yahoo: "https://query2.finance.yahoo.com",
  ecb: "https://data-api.ecb.europa.eu",
  boe: "https://www.bankofengland.co.uk",
  "mof-jp": "https://www.mof.go.jp",
  boc: "https://www.bankofcanada.ca",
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
          } else if (source === "ecb" || source === "boe" || source === "mof-jp" || source === "boc") {
            proxyReq.setHeader("User-Agent", "Claudia Securities");
            proxyReq.setHeader("Accept", "*/*");
            proxyReq.removeHeader("origin");
            proxyReq.removeHeader("referer");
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

/**
 * Dedicated Node fetch middleware for /ext/nasdaq-api/* so browser headers
 * forwarded by http-proxy do not trigger Akamai 502s in local dev.
 * EXTERNAL_BASES still lists nasdaq-api for verify:parity.
 */
function nasdaqDevProxy(): Plugin {
  return {
    name: "nasdaq-dev-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/ext/nasdaq-api", async (req, res) => {
        const pathAndQuery = req.url && req.url.startsWith("/") ? req.url : `/${req.url ?? ""}`;
        const target = `https://api.nasdaq.com${pathAndQuery}`;
        try {
          const upstream = await fetch(target, {
            method: "GET",
            headers: {
              "User-Agent":
                "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36",
              Accept: "application/json, text/plain, */*",
              "Accept-Language": "en-US,en;q=0.9",
              "Sec-Fetch-Mode": "cors",
            },
            redirect: "manual",
            signal: AbortSignal.timeout(15_000),
          });
          const body = Buffer.from(await upstream.arrayBuffer());
          res.statusCode = upstream.status;
          const ct = upstream.headers.get("content-type");
          if (ct) res.setHeader("Content-Type", ct);
          res.end(body);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: String(err instanceof Error ? err.message : err) }));
        }
      });
    },
  };
}

/**
 * Dedicated Node fetch middleware for /ext/yahoo/* that manages Yahoo's cookie+crumb session
 * and translates GET /v1/finance/visualization?date=YYYY-MM-DD into Yahoo's JSON POST.
 */
function yahooDevProxy(): Plugin {
  const UA =
    "Mozilla/5.0 (Windows NT 10.0; Win64; x64) AppleWebKit/537.36 (KHTML, like Gecko) Chrome/131.0.0.0 Safari/537.36";
  let session: { cookie: string; crumb: string; at: number } | null = null;
  let inflight: Promise<{ cookie: string; crumb: string }> | null = null;
  const TTL_MS = 30 * 60_000;

  async function fetchSession(): Promise<{ cookie: string; crumb: string }> {
    const r1 = await fetch("https://fc.yahoo.com/", { headers: { "User-Agent": UA }, redirect: "manual" });
    const setCookies = typeof r1.headers.getSetCookie === "function" ? r1.headers.getSetCookie() : [];
    const cookie = setCookies.map((c) => c.split(";")[0]?.trim() ?? "").filter(Boolean).join("; ");
    const r2 = await fetch("https://query1.finance.yahoo.com/v1/test/getcrumb", {
      headers: { "User-Agent": UA, Cookie: cookie },
    });
    const crumb = (await r2.text()).trim();
    if (!cookie || !crumb || crumb.includes("{")) {
      throw new Error("Could not acquire Yahoo Finance session crumb");
    }
    session = { cookie, crumb, at: Date.now() };
    return session;
  }

  async function getSession(force = false): Promise<{ cookie: string; crumb: string }> {
    if (!force && session && Date.now() - session.at < TTL_MS) return session;
    if (!force && inflight) return inflight;
    const p = fetchSession().finally(() => {
      if (inflight === p) inflight = null;
    });
    inflight = p;
    return p;
  }

  return {
    name: "yahoo-dev-proxy",
    apply: "serve",
    configureServer(server) {
      server.middlewares.use("/ext/yahoo", async (req, res) => {
        const pathAndQuery = req.url && req.url.startsWith("/") ? req.url : `/${req.url ?? ""}`;
        const parsed = new URL(`https://query2.finance.yahoo.com${pathAndQuery}`);
        try {
          let lastStatus = 502;
          let lastCt: string | null = null;
          let lastBody: Buffer = Buffer.from("{}");
          for (let attempt = 0; attempt < 2; attempt++) {
            const { cookie, crumb } = await getSession(attempt > 0);
            let upstream: Response;
            if (parsed.pathname === "/v1/finance/visualization") {
              const start = parsed.searchParams.get("date") ?? "";
              if (!/^\d{4}-\d{2}-\d{2}$/.test(start)) {
                res.statusCode = 400;
                res.end(JSON.stringify({ error: "Missing or invalid date=YYYY-MM-DD" }));
                return;
              }
              const next = new Date(`${start}T00:00:00Z`);
              next.setUTCDate(next.getUTCDate() + 1);
              const endParam = parsed.searchParams.get("end");
              const end = endParam && /^\d{4}-\d{2}-\d{2}$/.test(endParam) ? endParam : next.toISOString().slice(0, 10);
              upstream = await fetch(
                `https://query1.finance.yahoo.com/v1/finance/visualization?crumb=${encodeURIComponent(crumb)}&lang=en-US&region=US`,
                {
                  method: "POST",
                  headers: {
                    "User-Agent": UA,
                    Cookie: cookie,
                    "Content-Type": "application/json",
                    Accept: "application/json",
                  },
                  body: JSON.stringify({
                    size: 100,
                    offset: 0,
                    sortField: "intradaymarketcap",
                    sortType: "DESC",
                    entityIdType: "earnings",
                    includeFields: [
                      "ticker",
                      "companyshortname",
                      "startdatetime",
                      "startdatetimetype",
                      "epsestimate",
                      "epsactual",
                      "epssurprisepct",
                    ],
                    query: {
                      operator: "AND",
                      operands: [
                        { operator: "gte", operands: ["startdatetime", start] },
                        { operator: "lt", operands: ["startdatetime", end] },
                        { operator: "eq", operands: ["region", "us"] },
                      ],
                    },
                  }),
                  signal: AbortSignal.timeout(15_000),
                },
              );
            } else {
              parsed.searchParams.delete("crumb");
              parsed.searchParams.set("crumb", crumb);
              upstream = await fetch(parsed.toString(), {
                method: "GET",
                headers: { "User-Agent": UA, Cookie: cookie, Accept: "application/json" },
                signal: AbortSignal.timeout(15_000),
              });
            }
            lastStatus = upstream.status;
            lastCt = upstream.headers.get("content-type");
            lastBody = Buffer.from(await upstream.arrayBuffer());
            if (lastStatus !== 401) break;
          }
          res.statusCode = lastStatus;
          if (lastCt) res.setHeader("Content-Type", lastCt);
          res.end(lastBody);
        } catch (err) {
          res.statusCode = 502;
          res.setHeader("Content-Type", "application/json");
          res.end(JSON.stringify({ error: String(err instanceof Error ? err.message : err) }));
        }
      });
    },
  };
}

const runtimeVars = underVitest ? {} : { ...devVars(), ...process.env };
const gitInfo = makeGitInfo();

const clientRolldownOptions = {
  output: {
    codeSplitting: {
      groups: [
        { name: "vendor-dockview", test: /node_modules[\\/]dockview/ },
        { name: "vendor-react", test: /node_modules[\\/](react|react-dom|scheduler)/ },
        { name: "vendor-state", test: /node_modules[\\/]zustand/ },
      ],
    },
  },
};

const DOM_TS_TESTS = [
  "shell/platform.test.ts",
  "shell/auth/logout.test.ts",
  "shell/commandBar/execute.test.ts",
  "shell/popout/syncChannel.test.ts",
  "shell/windows/layoutSync.test.ts",
  "shared/api/connectivity.test.ts",
  "shared/local/client.test.ts",
  "shared/local/directory.test.ts",
  "shared/local/localdata.test.ts",
  "shared/local/routes.test.ts",
  "shared/local/sync.test.ts",
  "shared/market/priceStore.test.ts",
  "shared/platform/native.test.ts",
  "shared/theme/themes.test.ts",
  "features/analytics/report/tests/report.test.ts",
  "worker/desktop.test.ts",
];

export default defineConfig({
  define: {
    __BUILD_ID__: JSON.stringify(makeBuildId(gitInfo.commit)),
    __APP_VERSION__: JSON.stringify(readPackageVersion()),
    __GIT_INFO__: JSON.stringify(gitInfo),
    __DEV_HAS_FRED__: JSON.stringify(Boolean(runtimeVars["FRED_API_KEY"])),
    __DEV_HAS_TWELVEDATA__: JSON.stringify(Boolean(runtimeVars["TWELVE_DATA_API_KEY"])),
  },
  root: "shell",
  publicDir: false,
  plugins: underVitest
    ? [react()]
    : [
        react(),
        desktopUiDev(),
        nasdaqDevProxy(),
        yahooDevProxy(),
        ...(desktopClientOnly
          ? []
          : [cloudflare({ configPath: r("./wrangler.jsonc"), persistState: { path: r("./.wrangler/state") } })]),
      ],
  resolve: {
    alias: {
      "@shared": r("./shared"),
      "@shell": r("./shell"),
      "@features": r("./features"),
    },
  },
  server: underVitest ? undefined : { proxy: externalProxy() },
  build: desktopClientOnly
    ? { outDir: r("./dist/client"), emptyOutDir: true, rolldownOptions: clientRolldownOptions }
    : { outDir: r("./dist"), emptyOutDir: true },
  environments: desktopClientOnly
    ? undefined
    : {
        client: {
          build: {
            rolldownOptions: clientRolldownOptions,
          },
        },
      },
  test: {
    root: ".",
    globals: true,
    projects: [
      {
        extends: true,
        test: {
          name: "dom",
          root: ".",
          globals: true,
          environment: "jsdom",
          pool: "threads",
          include: ["{shell,shared,features,core,worker,scripts}/**/*.test.tsx", ...DOM_TS_TESTS],
        },
      },
      {
        extends: true,
        test: {
          name: "node",
          root: ".",
          globals: true,
          environment: "node",
          pool: "threads",
          isolate: false,
          include: ["{shell,shared,features,core,worker,scripts}/**/*.test.ts"],
          exclude: DOM_TS_TESTS,
        },
      },
    ],
  },
});
