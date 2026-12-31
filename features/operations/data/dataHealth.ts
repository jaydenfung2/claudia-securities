import type { FxRate, Position, Quote, SyncSecurity } from "@shared/api";
import type { ExternalSource, ExternalStatus } from "@shared/platform";

export type SourceAuthMode = "keyless" | "twelvedata_key" | "fred_key" | "sec_email";

export interface ExternalSourceSpec {
  source: ExternalSource;
  host: string;
  coverage: string;
  auth: SourceAuthMode;
  probePath: string;
}

/** Complete catalogue of all 18 external data sources wired across native.rs, vite, and platformFetch. */
export const EXTERNAL_SOURCE_CATALOG: readonly ExternalSourceSpec[] = [
  { source: "yahoo", host: "query2.finance.yahoo.com", coverage: "Global & London (XLON) quotes, history, FX, profiles", auth: "keyless", probePath: "/v8/finance/chart/AZN.L?range=5d&interval=1d" },
  { source: "twelvedata", host: "api.twelvedata.com", coverage: "US equity quotes, daily history, FX, logos (800/day)", auth: "twelvedata_key", probePath: "/time_series?symbol=AAPL&interval=1day&outputsize=1" },
  { source: "cboe", host: "cdn-api.cboe.com", coverage: "Delayed US equity & ETF options chains, fallback quotes", auth: "keyless", probePath: "/api/global/delayed_quotes/options/SPY.json" },
  { source: "nasdaq-api", host: "api.nasdaq.com", coverage: "US earnings surprises, holders, short interest, calendar", auth: "keyless", probePath: "/api/company/NVDA/earnings-surprise" },
  { source: "nasdaqtrader", host: "www.nasdaqtrader.com", coverage: "Public US ticker directory symbol files", auth: "keyless", probePath: "/dynamic/SymDir/nasdaqlisted.txt" },
  { source: "sec-data", host: "data.sec.gov", coverage: "SEC EDGAR submissions & XBRL JSON APIs", auth: "sec_email", probePath: "/submissions/CIK0000320193.json" },
  { source: "sec-www", host: "www.sec.gov", coverage: "SEC ticker map & filing indexes / statements", auth: "sec_email", probePath: "/files/company_tickers_exchange.json" },
  { source: "polymarket-gamma", host: "gamma-api.polymarket.com", coverage: "Polymarket events and market metadata", auth: "keyless", probePath: "/events?active=true&closed=false&limit=1" },
  { source: "polymarket-clob", host: "clob.polymarket.com", coverage: "Polymarket orderbooks", auth: "keyless", probePath: "/ok" },
  { source: "polymarket-data", host: "data-api.polymarket.com", coverage: "Polymarket price history v2", auth: "keyless", probePath: "/trades?limit=1" },
  { source: "google-news", host: "news.google.com", coverage: "Market & equity RSS news headlines", auth: "keyless", probePath: "/rss/search?q=markets&hl=en-US&gl=US&ceid=US:en" },
  { source: "treasury", host: "home.treasury.gov", coverage: "US Treasury daily yield curve CSV", auth: "keyless", probePath: "/resource-center/data-chart-center/interest-rates/daily-treasury-rates.csv/2026/all?type=daily_treasury_yield_curve&field_tdr_date_value=2026&page&_format=csv" },
  { source: "fiscaldata", host: "api.fiscaldata.treasury.gov", coverage: "US federal debt & fiscal JSON series", auth: "keyless", probePath: "/services/api/fiscal_service/v2/accounting/od/debt_to_penny?sort=-record_date&page%5Bsize%5D=1" },
  { source: "fred", host: "api.stlouisfed.org", coverage: "Optional FRED macro time series", auth: "fred_key", probePath: "/fred/series/observations?series_id=FEDFUNDS&limit=1&file_type=json" },
  { source: "ecb", host: "data-api.ecb.europa.eu", coverage: "ECB Euro Area sovereign yields & Deposit Facility", auth: "keyless", probePath: "/service/data/FM/B.U2.EUR.4F.KR.DFR.LEV?lastNObservations=1&format=csvdata" },
  { source: "boe", host: "www.bankofengland.co.uk", coverage: "Bank of England Bank Rate & UK gilt yields", auth: "keyless", probePath: "/boeapps/database/_iadb-fromshowcolumns.asp?csv.x=yes&Datefrom=01/Jan/2026&Dateto=now&SeriesCodes=IUDBEDR&CSVF=TN&UsingCodes=Y&VPD=Y&VFD=N" },
  { source: "mof-jp", host: "www.mof.go.jp", coverage: "Japan Ministry of Finance JGB daily yield curve", auth: "keyless", probePath: "/english/policy/jgbs/reference/interest_rate/jgbcme.csv" },
  { source: "boc", host: "www.bankofcanada.ca", coverage: "Bank of Canada Valet yields & policy rate", auth: "keyless", probePath: "/valet/observations/group/bond_yields_benchmark/json?recent=1" },
];

export interface SourceProbeResult {
  status: number | null;
  latencyMs: number | null;
  ok: boolean;
  note: string;
  checkedAt: string;
}

export function authModeConfigured(mode: SourceAuthMode, extStatus: ExternalStatus | null): { ready: boolean; label: string } {
  if (mode === "keyless") return { ready: true, label: "Keyless" };
  if (mode === "sec_email") return { ready: true, label: "SEC email" };
  if (mode === "twelvedata_key") {
    return extStatus?.twelvedata ? { ready: true, label: "Key set" } : { ready: false, label: "No key" };
  }
  return extStatus?.fred ? { ready: true, label: "Key set" } : { ready: false, label: "Optional" };
}

export interface PricingRow {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  isOpen: boolean;
  isLondon: boolean;
  quantity: number;
  priceLocal: number | null;
  prevCloseLocal: number | null;
  changePct: number | null;
  source: "twelvedata" | "yahoo" | "manual" | "missing";
  asOf: string | null;
  stale: boolean;
  quoteCurrency: string | null;
  fxToGbp: number | null;
  fxSource: string | null;
  marketValueGbp: number | null;
  status: "OK" | "Stale" | "Missing" | "Mismatch";
}

function fxRateFor(ccy: string, fx: Readonly<Record<string, FxRate>>): { rate: number | null; source: string | null } {
  const upper = ccy.trim().toUpperCase();
  if (upper === "GBP") return { rate: 1, source: "fixed" };
  if (upper === "GBX") return { rate: 0.01, source: "fixed" };
  const entry = fx[upper];
  if (!entry) return { rate: null, source: null };
  const n = Number(entry.rate);
  return Number.isFinite(n) && n > 0 ? { rate: n, source: entry.source } : { rate: null, source: entry.source };
}

/** Builds consolidated pricing rows joining securities, open positions, live quotes, and FX rates. */
export function buildPricingRows(params: {
  securities: readonly SyncSecurity[];
  positions: readonly Position[];
  quotes: Readonly<Record<string, Quote>>;
  fx: Readonly<Record<string, FxRate>>;
}): PricingRow[] {
  const { securities, positions, quotes, fx } = params;
  const posBySec = new Map<string, Position>();
  for (const p of positions) posBySec.set(p.securityId, p);

  const seen = new Set<string>();
  const allEntries: Array<{
    securityId: string;
    symbol: string;
    exchange: string;
    name: string;
    currency: string;
    quantity: number;
  }> = [];

  for (const p of positions) {
    const qty = Number(p.quantity);
    if (!Number.isFinite(qty) || qty === 0) continue;
    if (p.exchange.toUpperCase() === "CASH") continue;
    seen.add(p.securityId);
    allEntries.push({
      securityId: p.securityId,
      symbol: p.symbol.toUpperCase(),
      exchange: p.exchange.toUpperCase(),
      name: p.name,
      currency: p.currency.toUpperCase(),
      quantity: qty,
    });
  }

  for (const s of securities) {
    if (seen.has(s.securityId)) continue;
    if (s.exchange.toUpperCase() === "CASH") continue;
    const pos = posBySec.get(s.securityId);
    const qty = pos ? Number(pos.quantity) : 0;
    allEntries.push({
      securityId: s.securityId,
      symbol: s.symbol.toUpperCase(),
      exchange: s.exchange.toUpperCase(),
      name: s.name,
      currency: s.currency.toUpperCase(),
      quantity: Number.isFinite(qty) ? qty : 0,
    });
  }

  return allEntries
    .map((e): PricingRow => {
      const q = quotes[e.securityId];
      const priceLocal = q && Number.isFinite(Number(q.price)) ? Number(q.price) : null;
      const prevCloseLocal =
        q?.previousClose !== null && q?.previousClose !== undefined && Number.isFinite(Number(q.previousClose))
          ? Number(q.previousClose)
          : null;
      const changePct =
        priceLocal !== null && prevCloseLocal !== null && prevCloseLocal > 0
          ? ((priceLocal - prevCloseLocal) / prevCloseLocal) * 100
          : null;
      const quoteCurrency = q?.currency ? q.currency.toUpperCase() : null;
      const fxInfo = fxRateFor(e.currency, fx);
      const marketValueGbp =
        e.quantity !== 0 && priceLocal !== null && fxInfo.rate !== null
          ? e.quantity * priceLocal * fxInfo.rate
          : null;
      const mismatch = quoteCurrency !== null && quoteCurrency !== e.currency;
      const status: PricingRow["status"] =
        priceLocal === null ? "Missing" : mismatch ? "Mismatch" : q?.stale ? "Stale" : "OK";

      return {
        securityId: e.securityId,
        symbol: e.symbol,
        exchange: e.exchange,
        name: e.name,
        currency: e.currency,
        isOpen: e.quantity !== 0,
        isLondon: e.exchange === "XLON",
        quantity: e.quantity,
        priceLocal,
        prevCloseLocal,
        changePct,
        source: q?.source ?? "missing",
        asOf: q?.asOf ?? null,
        stale: Boolean(q?.stale),
        quoteCurrency,
        fxToGbp: fxInfo.rate,
        fxSource: fxInfo.source,
        marketValueGbp,
        status,
      };
    })
    .sort((a, b) => {
      if (a.isOpen !== b.isOpen) return a.isOpen ? -1 : 1;
      if (a.isLondon !== b.isLondon) return a.isLondon ? -1 : 1;
      return a.symbol.localeCompare(b.symbol);
    });
}

export type ReconSeverity = "issue" | "warn" | "ok";

export interface ReconCheckSummary {
  id: string;
  label: string;
  severity: ReconSeverity;
  count: number;
  detail: string;
}

export interface ReconFinding {
  id: string;
  checkId: string;
  severity: "issue" | "warn";
  symbol: string | null;
  exchange: string | null;
  securityId: string | null;
  summary: string;
  action: "pricing" | "price_edit" | "sec_edit";
}

export interface ReconReport {
  checks: ReconCheckSummary[];
  findings: ReconFinding[];
  issueCount: number;
  warnCount: number;
  cleanCount: number;
}

function tradingDaysSinceIso(isoOrDate: string, refDateIso: string): number {
  const day = isoOrDate.slice(0, 10);
  if (!/^\d{4}-\d{2}-\d{2}$/.test(day) || !/^\d{4}-\d{2}-\d{2}$/.test(refDateIso)) return 0;
  const start = Date.parse(`${day}T00:00:00Z`);
  const end = Date.parse(`${refDateIso}T00:00:00Z`);
  if (!Number.isFinite(start) || !Number.isFinite(end) || end <= start) return 0;
  let count = 0;
  for (let t = start + 86_400_000; t <= end; t += 86_400_000) {
    const dow = new Date(t).getUTCDay();
    if (dow !== 0 && dow !== 6) count += 1;
  }
  return count;
}

/** Runs consolidated reference-data, pricing, FX, and London GBX/GBP reconciliation checks. */
export function runDataReconciliation(params: {
  securities: readonly SyncSecurity[];
  positions: readonly Position[];
  quotes: Readonly<Record<string, Quote>>;
  fx: Readonly<Record<string, FxRate>>;
  refDateIso: string;
}): ReconReport {
  const { securities, positions, quotes, fx, refDateIso } = params;
  const secById = new Map<string, SyncSecurity>();
  for (const s of securities) secById.set(s.securityId, s);

  const openNonCash = positions.filter((p) => {
    const qty = Number(p.quantity);
    return Number.isFinite(qty) && qty !== 0 && p.exchange.toUpperCase() !== "CASH";
  });

  const findings: ReconFinding[] = [];

  // 1. Unpriced open positions
  const unpriced = openNonCash.filter((p) => {
    const q = quotes[p.securityId];
    return !q || !Number.isFinite(Number(q.price)) || Number(q.price) <= 0;
  });
  for (const p of unpriced) {
    findings.push({
      id: `unpriced:${p.securityId}`,
      checkId: "unpriced_open",
      severity: "issue",
      symbol: p.symbol,
      exchange: p.exchange,
      securityId: p.securityId,
      summary: `Open position ${p.exchange}:${p.symbol} has no live or manual price.`,
      action: "price_edit",
    });
  }

  // 2. Missing FX rates for non-GBP open holdings
  const missingFx = openNonCash.filter((p) => {
    const ccy = p.currency.toUpperCase();
    if (ccy === "GBP" || ccy === "GBX") return false;
    const rate = fx[ccy];
    return !rate || !Number.isFinite(Number(rate.rate)) || Number(rate.rate) <= 0;
  });
  for (const p of missingFx) {
    findings.push({
      id: `fx:${p.securityId}`,
      checkId: "missing_fx",
      severity: "issue",
      symbol: p.symbol,
      exchange: p.exchange,
      securityId: p.securityId,
      summary: `Missing ${p.currency.toUpperCase()}/GBP FX rate for ${p.symbol}.`,
      action: "pricing",
    });
  }

  // 3. London XLON currency audit (must be GBX or GBP, and quote currency must match security currency)
  const londonBad: Array<{ securityId: string; symbol: string; exchange: string; msg: string }> = [];
  for (const s of securities) {
    if (s.exchange.toUpperCase() !== "XLON") continue;
    const ccy = s.currency.toUpperCase();
    if (ccy !== "GBX" && ccy !== "GBP") {
      londonBad.push({
        securityId: s.securityId,
        symbol: s.symbol,
        exchange: s.exchange,
        msg: `XLON security ${s.symbol} uses currency ${ccy} instead of GBX or GBP.`,
      });
    } else {
      const q = quotes[s.securityId];
      if (q?.currency && q.currency.toUpperCase() !== ccy) {
        londonBad.push({
          securityId: s.securityId,
          symbol: s.symbol,
          exchange: s.exchange,
          msg: `XLON ${s.symbol} stored as ${ccy} but quote returned ${q.currency.toUpperCase()}.`,
        });
      }
    }
  }
  for (const item of londonBad) {
    findings.push({
      id: `xlon:${item.securityId}`,
      checkId: "london_ccy",
      severity: "issue",
      symbol: item.symbol,
      exchange: item.exchange,
      securityId: item.securityId,
      summary: item.msg,
      action: "sec_edit",
    });
  }

  // 4. Stale live quotes on open positions
  const staleOpen = openNonCash.filter((p) => quotes[p.securityId]?.stale === true);
  for (const p of staleOpen) {
    findings.push({
      id: `stale:${p.securityId}`,
      checkId: "stale_quotes",
      severity: "warn",
      symbol: p.symbol,
      exchange: p.exchange,
      securityId: p.securityId,
      summary: `Quote for ${p.symbol} is marked stale (last updated ${quotes[p.securityId]?.asOf?.slice(0, 10) ?? "unknown"}).`,
      action: "pricing",
    });
  }

  // 5. Duplicate active exchange:symbol pairs in security master
  const byPair = new Map<string, SyncSecurity[]>();
  for (const s of securities) {
    if (!s.active) continue;
    const key = `${s.exchange.toUpperCase()}:${s.symbol.toUpperCase()}`;
    const list = byPair.get(key);
    if (list) list.push(s);
    else byPair.set(key, [s]);
  }
  const dupPairs = [...byPair.entries()].filter(([, list]) => list.length > 1);
  for (const [key, list] of dupPairs) {
    findings.push({
      id: `dup:${key}`,
      checkId: "dup_securities",
      severity: "issue",
      symbol: list[0]!.symbol,
      exchange: list[0]!.exchange,
      securityId: list[0]!.securityId,
      summary: `${list.length} active securities share listing ${key}.`,
      action: "sec_edit",
    });
  }

  // 6. Inactive securities with non-zero open positions
  const inactiveOpen = openNonCash.filter((p) => {
    const sec = secById.get(p.securityId);
    return sec !== undefined && !sec.active;
  });
  for (const p of inactiveOpen) {
    findings.push({
      id: `inactive:${p.securityId}`,
      checkId: "inactive_open",
      severity: "warn",
      symbol: p.symbol,
      exchange: p.exchange,
      securityId: p.securityId,
      summary: `${p.exchange}:${p.symbol} is marked inactive yet holds qty ${p.quantity}.`,
      action: "sec_edit",
    });
  }

  // 7. Manual-only open holdings with closes older than 5 trading days
  const staleManual = openNonCash.filter((p) => {
    const q = quotes[p.securityId];
    if (!q || q.source !== "manual") return false;
    return tradingDaysSinceIso(q.asOf, refDateIso) > 5;
  });
  for (const p of staleManual) {
    const age = tradingDaysSinceIso(quotes[p.securityId]!.asOf, refDateIso);
    findings.push({
      id: `manual:${p.securityId}`,
      checkId: "stale_manual",
      severity: "warn",
      symbol: p.symbol,
      exchange: p.exchange,
      securityId: p.securityId,
      summary: `Manual close for ${p.symbol} is ${age} trading days old.`,
      action: "price_edit",
    });
  }

  const checks: ReconCheckSummary[] = [
    {
      id: "unpriced_open",
      label: "Open positions priced",
      severity: unpriced.length > 0 ? "issue" : "ok",
      count: unpriced.length,
      detail: unpriced.length > 0 ? `${unpriced.length} open holding(s) missing a price.` : "All open holdings have a quote or close.",
    },
    {
      id: "missing_fx",
      label: "FX rates to GBP",
      severity: missingFx.length > 0 ? "issue" : "ok",
      count: missingFx.length,
      detail: missingFx.length > 0 ? `${missingFx.length} holding(s) missing FX rate.` : "All non-GBP holdings have an FX rate.",
    },
    {
      id: "london_ccy",
      label: "London (XLON) currency audit",
      severity: londonBad.length > 0 ? "issue" : "ok",
      count: londonBad.length,
      detail: londonBad.length > 0 ? `${londonBad.length} XLON listing(s) with GBX/GBP mismatch.` : "All XLON securities aligned to GBX/GBP.",
    },
    {
      id: "stale_quotes",
      label: "Fresh live quotes",
      severity: staleOpen.length > 0 ? "warn" : "ok",
      count: staleOpen.length,
      detail: staleOpen.length > 0 ? `${staleOpen.length} open holding(s) using stale cached quotes.` : "Zero stale quotes on open holdings.",
    },
    {
      id: "dup_securities",
      label: "Unique active listings",
      severity: dupPairs.length > 0 ? "issue" : "ok",
      count: dupPairs.length,
      detail: dupPairs.length > 0 ? `${dupPairs.length} duplicate active listing pair(s).` : "Every active listing pair is unique.",
    },
    {
      id: "inactive_open",
      label: "Active status vs holdings",
      severity: inactiveOpen.length > 0 ? "warn" : "ok",
      count: inactiveOpen.length,
      detail: inactiveOpen.length > 0 ? `${inactiveOpen.length} inactive security(ies) still held.` : "No inactive securities hold open positions.",
    },
    {
      id: "stale_manual",
      label: "Manual close freshness (<= 5d)",
      severity: staleManual.length > 0 ? "warn" : "ok",
      count: staleManual.length,
      detail: staleManual.length > 0 ? `${staleManual.length} manual-priced holding(s) older than 5 trading days.` : "All manual closes are current.",
    },
  ];

  const issueCount = checks.filter((c) => c.severity === "issue").length;
  const warnCount = checks.filter((c) => c.severity === "warn").length;
  const cleanCount = checks.filter((c) => c.severity === "ok").length;
  return { checks, findings, issueCount, warnCount, cleanCount };
}
