// Shared helpers for the desktop scripts.
import { spawnSync } from "node:child_process";
import { existsSync } from "node:fs";
import { homedir } from "node:os";
import { dirname, join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

export const root = resolve(dirname(fileURLToPath(import.meta.url)), "..", "..");
export const desktopDir = join(root, "desktop");
export const srcTauri = join(desktopDir, "src-tauri");
export const pubkeyFile = join(desktopDir, "updater-pubkey.txt");
export const keyDir = join(homedir(), ".claudia-securities");
export const keyFile = join(keyDir, "updater.key");

/** Runs the locally installed Tauri CLI (no npx, so it works the same on every OS). */
export function tauri(args, { cwd = desktopDir, env = process.env } = {}) {
  const bin = join(root, "node_modules", "@tauri-apps", "cli", "tauri.js");
  if (!existsSync(bin)) {
    throw new Error("The Tauri CLI is not installed. Run npm ci first.");
  }
  return spawnSync(process.execPath, [bin, ...args], { cwd, env, stdio: "inherit" });
}

/** Runs the locally installed wrangler. */
export function wrangler(args, { input, capture = false } = {}) {
  const bin = join(root, "node_modules", "wrangler", "bin", "wrangler.js");
  // With capture, stdout is returned in result.stdout. stderr always stays on the console.
  return spawnSync(process.execPath, [bin, ...args], {
    cwd: root,
    stdio: [input === undefined ? "inherit" : "pipe", capture ? "pipe" : "inherit", "inherit"],
    input,
    encoding: capture ? "utf8" : undefined,
  });
}

/** Prompts on the terminal without echoing what is typed. */
export function promptHidden(question) {
  return new Promise((resolvePrompt) => {
    process.stdout.write(question);
    const stdin = process.stdin;
    if (!stdin.isTTY) {
      let data = "";
      stdin.setEncoding("utf8");
      stdin.on("data", (c) => (data += c));
      stdin.on("end", () => resolvePrompt(data.split("\n")[0] ?? ""));
      return;
    }
    let value = "";
    stdin.setRawMode(true);
    stdin.resume();
    stdin.setEncoding("utf8");
    const onData = (ch) => {
      for (const c of ch) {
        if (c === "\r" || c === "\n" || c === "\u0004") {
          stdin.setRawMode(false);
          stdin.pause();
          stdin.off("data", onData);
          process.stdout.write("\n");
          return resolvePrompt(value);
        }
        if (c === "\u0003") process.exit(130);
        if (c === "\u007f" || c === "\b") value = value.slice(0, -1);
        else value += c;
      }
    };
    stdin.on("data", onData);
  });
}

/** Prompts with visible input. */
export function prompt(question) {
  return new Promise((resolvePrompt) => {
    process.stdout.write(question);
    process.stdin.setEncoding("utf8");
    process.stdin.resume();
    process.stdin.once("data", (d) => {
      process.stdin.pause();
      resolvePrompt(String(d).trim());
    });
  });
}
