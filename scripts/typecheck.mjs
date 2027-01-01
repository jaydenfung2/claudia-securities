// Runs browser and worker TypeScript checks in parallel using tsgo (native Go compiler).
import { spawn } from "node:child_process";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const tsgoBin = resolve(root, "node_modules", "@typescript", "native-preview", "lib", "tsgo.js");

const targets = [
  { name: "browser", project: "tsconfig.json" },
  { name: "worker", project: "tsconfig.worker.json" },
];

function runTarget({ name, project }) {
  return new Promise((resolveRun) => {
    const start = Date.now();
    const child = spawn(process.execPath, [tsgoBin, "--noEmit", "-p", project], {
      cwd: root,
      stdio: ["ignore", "pipe", "pipe"],
    });
    let stdout = "";
    let stderr = "";
    child.stdout.on("data", (chunk) => {
      stdout += chunk.toString();
    });
    child.stderr.on("data", (chunk) => {
      stderr += chunk.toString();
    });
    child.on("error", (err) => {
      resolveRun({ name, project, code: 1, ms: Date.now() - start, stdout, stderr: stderr + err.message });
    });
    child.on("close", (code) => {
      resolveRun({ name, project, code: code ?? 1, ms: Date.now() - start, stdout, stderr });
    });
  });
}

const t0 = Date.now();
const results = await Promise.all(targets.map(runTarget));
let failed = false;

for (const res of results) {
  const output = (res.stdout + res.stderr).trim();
  if (res.code !== 0) {
    failed = true;
    console.error(`FAIL  typecheck ${res.name} (${res.project}) [${res.ms}ms]`);
    if (output) console.error(output);
  } else {
    console.log(`PASS  typecheck ${res.name} (${res.project}) [${res.ms}ms]`);
    if (output) console.log(output);
  }
}

console.log(`Typecheck finished in ${Date.now() - t0}ms.`);
if (failed) process.exit(1);
