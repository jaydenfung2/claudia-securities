// Fails when wrangler.jsonc still holds placeholder values for the target.
// Usage: node scripts/check-deploy-config.mjs [env]   (no env = production)
import { readFileSync } from "node:fs";
import { resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const raw = readFileSync(resolve(root, "wrangler.jsonc"), "utf8");
// Strip // and /* */ comments that are not inside strings, then parse.
const json = raw.replace(/("(?:[^"\\]|\\.)*")|\/\/[^\n]*|\/\*[\s\S]*?\*\//g, (m, str) => str ?? "");
const config = JSON.parse(json);

const envName = process.argv[2] || "";
const target = envName ? config.env?.[envName] : config;
if (!target) {
  console.error(`No env "${envName}" in wrangler.jsonc.`);
  process.exit(1);
}

const problems = [];
for (const db of target.d1_databases ?? []) {
  if (!db.database_id || db.database_id.includes("REPLACE")) problems.push(`D1 ${db.database_name} has no database_id`);
}
for (const [key, value] of Object.entries(target.vars ?? {})) {
  if (typeof value === "string" && value.includes("REPLACE")) problems.push(`vars.${key} is still a placeholder`);
}
if (target.vars?.AUTH_MODE) problems.push("vars.AUTH_MODE must never be set for a deploy");

if (problems.length > 0) {
  console.error(`wrangler.jsonc is not ready for ${envName || "production"}:\n- ${problems.join("\n- ")}`);
  process.exit(1);
}
console.log(`wrangler.jsonc is ready for ${envName || "production"}.`);
