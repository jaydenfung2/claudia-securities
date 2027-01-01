// Gathers migrations into root migrations/: core first, then features by locked sequence.
// Files are prefixed so wrangler (which sorts by filename) applies them in order.
// /migrations/ is git-ignored, so LOCKED_KEYS guarantees identical numbering on fresh CI checkouts.
import { cpSync, existsSync, mkdirSync, readdirSync, readFileSync, rmSync } from "node:fs";
import { join, resolve } from "node:path";
import { fileURLToPath } from "node:url";

const root = resolve(fileURLToPath(new URL("..", import.meta.url)));
const out = join(root, "migrations");

const LOCKED_KEYS = [
  "core_core_users_audit.sql",
  "core_core_reference_and_book.sql",
  "core_market.sql",
  "core_desktop_releases.sql",
  "core_security_directory.sql",
  "core_security_directory_cik.sql",
  "core_user_layouts.sql",
  "core_retire_server_market_data.sql",
  "comp_comp_groups.sql",
  "hedge_hedge_scenarios.sql",
  "macro_macro_notes.sql",
  "news_news_pins.sql",
  "opts_opts_strategies.sql",
  "poly_poly_links.sql",
  "attr_attr_benchmarks.sql",
  "btst_btst_strategies.sql",
  "cal_cal_events.sql",
  "dcf_dcf_models.sql",
  "eqs_eqs_screens.sql",
  "ern_ern_notes.sql",
  "mon_mon_lists.sql",
  "own_own_watches.sql",
  "rebal_rebal_models.sql",
  "risk_risk_limits.sql",
  "thesis_thesis_memos.sql",
  "alert_alert_rules.sql",
  "core_portfolio_trading_fx.sql",
  "core_roles_and_trade_approval.sql",
  "notes_notes_docs.sql",
  "idea_idea_items.sql",
  "core_user_bookmarks.sql",
  "lib_lib_links.sql",
  "meet_meet_items.sql",
  "meet_meet_history.sql",
  "core_fx_funding.sql",
  "risk_risk_limits_expand_metrics.sql",
];

const sqlFiles = (dir) =>
  existsSync(dir) ? readdirSync(dir).filter((f) => f.endsWith(".sql")).sort() : [];

const existingSeq = new Map();
let maxExisting = LOCKED_KEYS.length;
LOCKED_KEYS.forEach((key, idx) => existingSeq.set(key, idx + 1));

if (existsSync(out)) {
  for (const file of sqlFiles(out)) {
    const m = /^(\d{4})_(.+)$/.exec(file);
    if (!m) continue;
    const seq = Number(m[1]);
    if (Number.isInteger(seq) && seq > 0 && !existingSeq.has(m[2])) {
      existingSeq.set(m[2], seq);
      if (seq > maxExisting) maxExisting = seq;
    }
  }
}

const sources = [{ name: "core", dir: join(root, "core", "migrations") }];
const featuresDir = join(root, "features");
if (existsSync(featuresDir)) {
  const groups = readdirSync(featuresDir, { withFileTypes: true })
    .filter((d) => d.isDirectory())
    .map((d) => d.name)
    .sort();
  for (const g of groups) {
    const groupDir = join(featuresDir, g);
    // Support both features/<group>/<feature>/migrations and legacy features/<feature>/migrations.
    const direct = join(groupDir, "migrations");
    if (existsSync(direct)) sources.push({ name: g, dir: direct });
    const feats = readdirSync(groupDir, { withFileTypes: true })
      .filter((d) => d.isDirectory() && d.name !== "migrations")
      .map((d) => d.name)
      .sort();
    for (const f of feats) {
      const mdir = join(groupDir, f, "migrations");
      if (existsSync(mdir)) sources.push({ name: f, dir: mdir });
    }
  }
}

mkdirSync(out, { recursive: true });

let nextSeq = maxExisting + 1;
const planned = [];
for (const { name, dir } of sources) {
  for (const file of sqlFiles(dir)) {
    const key = `${name}_${file.replace(/^\d+_/, "")}`;
    const seq = existingSeq.get(key) ?? nextSeq++;
    planned.push({ src: join(dir, file), label: join(name, file), seq, key });
  }
}
planned.sort((a, b) => a.seq - b.seq);

const plannedNames = new Set(planned.map((item) => `${String(item.seq).padStart(4, "0")}_${item.key}`));
let removed = 0;
for (const file of sqlFiles(out)) {
  if (!plannedNames.has(file)) {
    rmSync(join(out, file), { force: true });
    removed++;
  }
}

let updated = 0;
let unchanged = 0;
for (const item of planned) {
  const target = `${String(item.seq).padStart(4, "0")}_${item.key}`;
  const targetPath = join(out, target);
  if (existsSync(targetPath)) {
    const srcBuf = readFileSync(item.src);
    const dstBuf = readFileSync(targetPath);
    if (srcBuf.equals(dstBuf)) {
      unchanged++;
      continue;
    }
  }
  cpSync(item.src, targetPath);
  updated++;
  console.log(`${item.label} -> migrations/${target}`);
}
console.log(`Gathered ${planned.length} migration(s) (${updated} updated, ${unchanged} unchanged${removed ? `, ${removed} removed` : ""}).`);
