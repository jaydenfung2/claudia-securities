// One-time idempotent importer for WHFS_Portfolio_Management_Master_Spreadsheet_(1).xlsx
// Pure Node (fs, zlib, path, child_process) — zero external dependencies.
//
// Usage:
//   node scripts/import-whfs-excel.mjs --verify-only
//   node scripts/import-whfs-excel.mjs --sql-out path/to/import.sql
//   node scripts/import-whfs-excel.mjs --local
//   node scripts/import-whfs-excel.mjs --file path/to/file.xlsx --sql-out out.sql
import { spawnSync } from "node:child_process";
import { mkdirSync, readFileSync, writeFileSync } from "node:fs";
import { dirname, resolve } from "node:path";
import { inflateRawSync } from "node:zlib";

const DEFAULT_XLSX =
  "C:\\Users\\Jayden\\.gemini\\antigravity\\brain\\5bfd648d-a1f7-4d10-9067-0d727eecfc22\\.user_uploaded\\media_1797733128988_30b11014.xlsx";

const SECURITY_META = {
  RDDT: { id: "sec_whfs_rddt", symbol: "RDDT", exchange: "XNYS", name: "Reddit Inc", assetClass: "equity", currency: "USD" },
  META: { id: "sec_whfs_meta", symbol: "META", exchange: "XNAS", name: "Meta Platforms Inc", assetClass: "equity", currency: "USD" },
  "NYSE:LLY": { id: "sec_whfs_lly", symbol: "LLY", exchange: "XNYS", name: "Eli Lilly and Company", assetClass: "equity", currency: "USD" },
  UFIV: { id: "sec_whfs_ufiv", symbol: "UFIV", exchange: "XNAS", name: "US Treasury 5 Year Note ETF", assetClass: "etf", currency: "USD" },
  "FRA:KOZ1": { id: "sec_whfs_koz1", symbol: "KOZ1", exchange: "XFRA", name: "Kongsberg Gruppen AS", assetClass: "equity", currency: "EUR" },
  "NASDAQ:NFLX": { id: "sec_whfs_nflx", symbol: "NFLX", exchange: "XNAS", name: "Netflix Inc", assetClass: "equity", currency: "USD" },
  "LON:AZN": { id: "sec_whfs_azn", symbol: "AZN", exchange: "XLON", name: "AstraZeneca PLC", assetClass: "equity", currency: "GBX" },
  ONON: { id: "sec_whfs_onon", symbol: "ONON", exchange: "XNYS", name: "On Holding AG", assetClass: "equity", currency: "USD" },
  COPX: { id: "sec_whfs_copx", symbol: "COPX", exchange: "ARCX", name: "Global X Copper Miners ETF", assetClass: "etf", currency: "USD" },
  WM: { id: "sec_whfs_wm", symbol: "WM", exchange: "XNYS", name: "Waste Management Inc", assetClass: "equity", currency: "USD" },
  RPRX: { id: "sec_whfs_rprx", symbol: "RPRX", exchange: "XNAS", name: "Royalty Pharma plc", assetClass: "equity", currency: "USD" },
  "BATS:CORD": { id: "sec_whfs_cord", symbol: "CORD", exchange: "BATS", name: "T-REX 2X Inverse CRWV Daily Target ETF", assetClass: "etf", currency: "USD" },
};

function getArg(flag) {
  const idx = process.argv.indexOf(flag);
  return idx >= 0 && idx + 1 < process.argv.length ? process.argv[idx + 1] : null;
}

function readZip(buf) {
  let eocd = -1;
  for (let i = buf.length - 22; i >= Math.max(0, buf.length - 65557); i--) {
    if (buf.readUInt32LE(i) === 0x06054b50) {
      eocd = i;
      break;
    }
  }
  if (eocd < 0) throw new Error("Invalid xlsx zip: EOCD not found");
  const cdOffset = buf.readUInt32LE(eocd + 16);
  const cdCount = buf.readUInt16LE(eocd + 10);
  const files = {};
  let p = cdOffset;
  for (let i = 0; i < cdCount; i++) {
    const comp = buf.readUInt16LE(p + 10);
    const compSize = buf.readUInt32LE(p + 20);
    const nameLen = buf.readUInt16LE(p + 28);
    const extraLen = buf.readUInt16LE(p + 30);
    const commentLen = buf.readUInt16LE(p + 32);
    const locOffset = buf.readUInt32LE(p + 42);
    const name = buf.toString("utf8", p + 46, p + 46 + nameLen);
    p += 46 + nameLen + extraLen + commentLen;
    const locNameLen = buf.readUInt16LE(locOffset + 26);
    const locExtraLen = buf.readUInt16LE(locOffset + 28);
    const dataStart = locOffset + 30 + locNameLen + locExtraLen;
    const raw = buf.subarray(dataStart, dataStart + compSize);
    files[name] = comp === 8 ? inflateRawSync(raw).toString("utf8") : raw.toString("utf8");
  }
  return files;
}

function parseWorkbook(filePath) {
  const files = readZip(readFileSync(filePath));
  const wb = files["xl/workbook.xml"];
  const rels = files["xl/_rels/workbook.xml.rels"];
  const ssXml = files["xl/sharedStrings.xml"] || "";
  const ss = [...ssXml.matchAll(/<si>([\s\S]*?)<\/si>/g)].map((m) =>
    [...m[1].matchAll(/<t[^>]*>([\s\S]*?)<\/t>/g)].map((t) => t[1]).join(""),
  );
  const relMap = {};
  for (const m of rels.matchAll(/Id="([^"]+)"[^>]*Target="([^"]+)"/g)) relMap[m[1]] = m[2];
  const sheets = {};
  for (const m of wb.matchAll(/<sheet [^>]*name="([^"]+)"[^>]*r:id="([^"]+)"/g)) {
    const name = m[1];
    const target = "xl/" + relMap[m[2]].replace(/^\/?xl\//, "");
    const xml = files[target] || "";
    const rows = [];
    for (const rm of xml.matchAll(/<row[^>]*r="(\d+)"[^>]*>([\s\S]*?)<\/row>/g)) {
      const row = { r: Number(rm[1]) };
      for (const cm of rm[2].matchAll(/<c r="([A-Z]+)\d+"([^>]*)>([\s\S]*?)<\/c>/g)) {
        const col = cm[1];
        const attrs = cm[2];
        const inner = cm[3];
        const t = (attrs.match(/t="([^"]+)"/) || [])[1];
        const v = (inner.match(/<v>([\s\S]*?)<\/v>/) || [])[1];
        row[col] = t === "s" && v !== undefined ? ss[Number(v)] : v;
      }
      if (Object.keys(row).length > 1) rows.push(row);
    }
    sheets[name] = rows;
  }
  return sheets;
}

function excelSerialToIso(serial) {
  const n = Number(serial);
  if (!Number.isFinite(n)) throw new Error(`Invalid Excel date serial: ${serial}`);
  const ms = Math.round((n - 25569) * 86_400_000);
  return new Date(ms).toISOString().slice(0, 10);
}

function fmt(n, dp = 8) {
  const fixed = Number(n).toFixed(dp);
  return fixed.replace(/(\.\d*?[1-9])0+$/, "$1").replace(/\.0+$/, "");
}

function esc(s) {
  if (s === null || s === undefined) return "NULL";
  return `'${String(s).replaceAll("'", "''")}'`;
}

function addBusinessDays(date, days) {
  const d = new Date(`${date}T00:00:00Z`);
  let left = days;
  while (left > 0) {
    d.setUTCDate(d.getUTCDate() + 1);
    const dow = d.getUTCDay();
    if (dow !== 0 && dow !== 6) left--;
  }
  return d.toISOString().slice(0, 10);
}

function loadAndNormalize(filePath) {
  const sheets = parseWorkbook(filePath);
  const settingsRows = sheets["Trade Settings"] || [];
  const capRow = settingsRows.find((r) => String(r.A || "").trim() === "Starting Capital");
  const startingCapital = capRow ? Number(capRow.B) : 10000;
  if (!Number.isFinite(startingCapital) || startingCapital <= 0) {
    throw new Error(`Invalid Starting Capital: ${capRow?.B}`);
  }

  const logRows = (sheets["Trade Log"] || []).filter((r) => r.r > 1 && r.B && r.C);
  if (logRows.length !== 15) {
    throw new Error(`Expected 15 trades in Trade Log, got ${logRows.length}`);
  }

  const trades = [];
  const secSet = new Map();
  const fxDaily = new Map();
  const pricesDaily = new Map();

  for (let i = 0; i < logRows.length; i++) {
    const row = logRows[i];
    const rawTicker = String(row.B).trim();
    const meta = SECURITY_META[rawTicker];
    if (!meta) throw new Error(`Unmapped ticker in Trade Log row ${row.r}: ${rawTicker}`);
    secSet.set(meta.id, meta);

    const tradeDate = excelSerialToIso(row.A);
    const side = String(row.C).trim().toLowerCase();
    const excelPx = Number(row.F);
    const excelFx = Number(row.H);
    const valueGbp = Number(row.J);
    const excelShares = Number(row.K);

    // Fix LON:AZN pence vs pounds: Excel stores 14056 pence with raw 0.02134 shares for £300;
    // terminal stores XLON in GBX (pence) with fx_rate = 0.01, so shares = 300 / (14056 * 0.01) = 2.134319863.
    let quantity;
    let price;
    let fxRate;
    if (rawTicker === "LON:AZN") {
      price = excelPx; // 14056 pence
      fxRate = 0.01;
      quantity = valueGbp / (excelPx * 0.01); // 2.134319863...
    } else {
      price = excelPx;
      fxRate = meta.currency === "GBP" ? 1 : 1 / excelFx;
      quantity = excelShares;
    }

    const tradeId = `tr_whfs_${String(i + 1).padStart(2, "0")}`;
    trades.push({
      tradeId,
      portfolioId: "pf_main",
      securityId: meta.id,
      symbol: meta.symbol,
      exchange: meta.exchange,
      currency: meta.currency,
      side,
      quantity: fmt(quantity, 9),
      price: fmt(price, 6),
      fees: "0",
      tradeDate,
      settleDate: addBusinessDays(tradeDate, 2),
      fxRate: fmt(fxRate, 9),
      settlementCurrency: "GBP",
      sizingMode: "pct_capital",
      execPriceSource: "excel_import",
      note: rawTicker === "LON:AZN" ? "Imported from WHFS Excel (GBX pence normalized)" : "Imported from WHFS Excel",
      createdBy: "user_jayden",
      createdAt: `${tradeDate}T12:${String(i).padStart(2, "0")}:00.000Z`,
    });

    pricesDaily.set(`${meta.id}:${tradeDate}`, {
      securityId: meta.id,
      date: tradeDate,
      close: fmt(price, 6),
      source: "excel_import",
    });

    if (meta.currency !== "GBP" && meta.currency !== "GBX") {
      fxDaily.set(`${meta.currency}GBP:${tradeDate}`, {
        pair: `${meta.currency}GBP`,
        date: tradeDate,
        rate: fmt(fxRate, 9),
      });
    }
  }

  // Reconcile exact AVCO positions (local) & cash/realised P&L (GBP).
  const posLocal = new Map();
  const posGbp = new Map();
  let freeCashGbp = startingCapital;

  for (const t of trades) {
    const qty = Number(t.quantity);
    const pxLocal = Number(t.price);
    const fx = Number(t.fxRate);
    const pxGbp = pxLocal * fx;
    const isBuy = t.side === "buy" || t.side === "cover";
    const delta = isBuy ? qty : -qty;

    const stL = posLocal.get(t.securityId) ?? { qty: 0, cost: 0, realised: 0 };
    const stG = posGbp.get(t.securityId) ?? { qty: 0, cost: 0, realised: 0 };

    const openSign = Math.abs(stL.qty) < 1e-12 ? 0 : stL.qty > 0 ? 1 : -1;
    if (openSign === 0 || openSign === (delta > 0 ? 1 : -1)) {
      stL.qty += delta;
      stL.cost += qty * pxLocal;
      stG.qty += delta;
      stG.cost += qty * pxGbp;
      freeCashGbp -= qty * pxGbp;
    } else {
      const held = Math.abs(stL.qty);
      const closing = Math.min(qty, held);
      const frac = closing / held;
      const closedCostL = frac >= 1 - 1e-12 ? stL.cost : stL.cost * frac;
      const closedCostG = frac >= 1 - 1e-12 ? stG.cost : stG.cost * frac;
      const closedValL = closing * pxLocal;
      const closedValG = closing * pxGbp;
      stL.realised += openSign > 0 ? closedValL - closedCostL : closedCostL - closedValL;
      stG.realised += openSign > 0 ? closedValG - closedCostG : closedCostG - closedValG;
      stL.qty = Math.abs(stL.qty + delta) < 1e-9 ? 0 : stL.qty + delta;
      stG.qty = stL.qty;
      stL.cost = stL.qty === 0 ? 0 : stL.cost - closedCostL;
      stG.cost = stG.qty === 0 ? 0 : stG.cost - closedCostG;
      freeCashGbp += closedValG;
    }
    posLocal.set(t.securityId, stL);
    posGbp.set(t.securityId, stG);
  }

  const positions = [...posLocal.entries()].map(([securityId, s]) => ({
    securityId,
    quantity: Math.abs(s.qty) < 1e-9 ? "0" : fmt(s.qty, 9),
    avgCost: Math.abs(s.qty) < 1e-9 ? "0" : fmt(s.cost / Math.abs(s.qty), 8),
    realisedPnl: fmt(s.realised, 8),
  }));

  const openPositions = positions.filter((p) => p.quantity !== "0");
  const closedPositions = positions.filter((p) => p.quantity === "0");
  const totalRealisedGbp = [...posGbp.values()].reduce((acc, s) => acc + s.realised, 0);
  const openCostGbp = [...posGbp.values()].reduce((acc, s) => acc + (Math.abs(s.qty) >= 1e-9 ? s.cost : 0), 0);

  return {
    startingCapital,
    inceptionDate: trades[0].tradeDate,
    securities: [...secSet.values()],
    trades,
    positions,
    pricesDaily: [...pricesDaily.values()],
    fxDaily: [...fxDaily.values()],
    summary: {
      tradeCount: trades.length,
      securityCount: secSet.size,
      openCount: openPositions.length,
      closedCount: closedPositions.length,
      freeCashGbp,
      openCostGbp,
      totalRealisedGbp,
    },
  };
}

function assertReconciliation(s) {
  const checks = [
    [s.tradeCount === 15, `Expected 15 trades, got ${s.tradeCount}`],
    [s.securityCount === 12, `Expected 12 securities, got ${s.securityCount}`],
    [s.openCount === 10, `Expected 10 open holdings, got ${s.openCount}`],
    [s.closedCount === 2, `Expected 2 closed holdings, got ${s.closedCount}`],
    [Math.abs(s.freeCashGbp - 5847.10) <= 0.02, `Free Cash mismatch: got £${s.freeCashGbp.toFixed(4)}, expected £5847.10`],
    [Math.abs(s.openCostGbp - 4150.00) <= 0.02, `Open Cost mismatch: got £${s.openCostGbp.toFixed(4)}, expected £4150.00`],
    [Math.abs(s.totalRealisedGbp - -2.8965) <= 0.02, `Realised P&L mismatch: got £${s.totalRealisedGbp.toFixed(4)}, expected -£2.90`],
  ];
  for (const [ok, msg] of checks) {
    if (!ok) throw new Error(`Reconciliation FAILED: ${msg}`);
  }
}

function buildSql(data) {
  const lines = [
    "-- WHFS Excel one-time import (idempotent). Generated by scripts/import-whfs-excel.mjs",
    `UPDATE portfolios SET starting_capital = ${esc(fmt(data.startingCapital, 2))}, inception_date = ${esc(data.inceptionDate)}, benchmark_symbol = 'SPY' WHERE portfolio_id = 'pf_main';`,
    "",
  ];
  for (const s of data.securities) {
    lines.push(
      `INSERT OR IGNORE INTO securities (security_id, symbol, exchange, name, asset_class, currency, isin, active, version) VALUES (${esc(s.id)}, ${esc(s.symbol)}, ${esc(s.exchange)}, ${esc(s.name)}, ${esc(s.assetClass)}, ${esc(s.currency)}, NULL, 1, 1);`,
    );
  }
  lines.push("");
  for (const t of data.trades) {
    lines.push(
      `INSERT OR IGNORE INTO trades (trade_id, portfolio_id, security_id, side, quantity, price, fees, trade_date, settle_date, status, supersedes, note, fx_rate, settlement_currency, sizing_mode, exec_price_source, linked_trade_id, created_by, created_at, version) VALUES (${esc(t.tradeId)}, ${esc(t.portfolioId)}, ${esc(t.securityId)}, ${esc(t.side)}, ${esc(t.quantity)}, ${esc(t.price)}, ${esc(t.fees)}, ${esc(t.tradeDate)}, ${esc(t.settleDate)}, 'booked', NULL, ${esc(t.note)}, ${esc(t.fxRate)}, ${esc(t.settlementCurrency)}, ${esc(t.sizingMode)}, ${esc(t.execPriceSource)}, NULL, ${esc(t.createdBy)}, ${esc(t.createdAt)}, 1);`,
    );
  }
  lines.push("");
  for (const p of data.pricesDaily) {
    lines.push(
      `INSERT OR IGNORE INTO prices_daily (security_id, date, close, source) VALUES (${esc(p.securityId)}, ${esc(p.date)}, ${esc(p.close)}, ${esc(p.source)});`,
    );
  }
  lines.push("");
  for (const f of data.fxDaily) {
    lines.push(`INSERT OR IGNORE INTO fx_daily (pair, date, rate) VALUES (${esc(f.pair)}, ${esc(f.date)}, ${esc(f.rate)});`);
  }
  lines.push("");
  lines.push("DELETE FROM positions WHERE portfolio_id = 'pf_main';");
  for (const pos of data.positions) {
    lines.push(
      `INSERT INTO positions (portfolio_id, security_id, quantity, avg_cost, realised_pnl, updated_at) VALUES ('pf_main', ${esc(pos.securityId)}, ${esc(pos.quantity)}, ${esc(pos.avgCost)}, ${esc(pos.realisedPnl)}, '2026-12-20T00:00:00.000Z');`,
    );
  }
  return lines.join("\n") + "\n";
}

const filePath = getArg("--file") || DEFAULT_XLSX;
const sqlOut = getArg("--sql-out");
const verifyOnly = process.argv.includes("--verify-only");
const applyLocal = process.argv.includes("--local");

const data = loadAndNormalize(filePath);
assertReconciliation(data.summary);

console.log("WHFS Excel Reconciliation PASSED:");
console.log(`  Starting capital : £${data.startingCapital.toFixed(2)}`);
console.log(`  Inception date   : ${data.inceptionDate}`);
console.log(`  Securities       : ${data.summary.securityCount}`);
console.log(`  Trades           : ${data.summary.tradeCount}`);
console.log(`  Open holdings    : ${data.summary.openCount}`);
console.log(`  Closed holdings  : ${data.summary.closedCount}`);
console.log(`  Open cost (GBP)  : £${data.summary.openCostGbp.toFixed(2)}`);
console.log(`  Free cash (GBP)  : £${data.summary.freeCashGbp.toFixed(2)}`);
console.log(`  Realised (GBP)   : £${data.summary.totalRealisedGbp.toFixed(4)}`);

if (verifyOnly) process.exit(0);

const sql = buildSql(data);
if (sqlOut) {
  const abs = resolve(sqlOut);
  mkdirSync(dirname(abs), { recursive: true });
  writeFileSync(abs, sql, "utf8");
  console.log(`Wrote SQL to ${abs}`);
}

if (applyLocal) {
  const tmpFile = resolve("migrations/.whfs-import-local.sql");
  writeFileSync(tmpFile, sql, "utf8");
  const npx = process.platform === "win32" ? "npx.cmd" : "npx";
  const r = spawnSync(npx, ["wrangler", "d1", "execute", "DB", "--local", "--file", tmpFile], {
    stdio: "inherit",
    shell: process.platform === "win32",
  });
  if (r.error || r.status !== 0) process.exit(r.status ?? 1);
  console.log("Applied WHFS import to local D1.");
}
