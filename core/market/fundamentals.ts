import { FA_KIND, FA_LINES, type FaLine, type FaPeriod, type FundamentalsResponse } from "../../shared/api/fundamentals";
import type { SecConcept, SecFact } from "./providers/sec";

/** Tag fallbacks per line, in order of preference. */
export const US_GAAP_TAGS: Readonly<Record<FaLine, readonly string[]>> = {
  revenue: ["Revenues", "RevenueFromContractWithCustomerExcludingAssessedTax", "SalesRevenueNet", "RevenueFromContractWithCustomerIncludingAssessedTax"],
  grossProfit: ["GrossProfit"],
  operatingIncome: ["OperatingIncomeLoss"],
  netIncome: ["NetIncomeLoss", "ProfitLoss"],
  epsDiluted: ["EarningsPerShareDiluted", "EarningsPerShareBasicAndDiluted"],
  dilutedShares: ["WeightedAverageNumberOfDilutedSharesOutstanding"],
  cash: ["CashAndCashEquivalentsAtCarryingValue", "CashCashEquivalentsRestrictedCashAndRestrictedCashEquivalents"],
  totalAssets: ["Assets"],
  totalLiabilities: ["Liabilities"],
  equity: ["StockholdersEquity", "StockholdersEquityIncludingPortionAttributableToNoncontrollingInterest"],
  longTermDebt: ["LongTermDebtNoncurrent", "LongTermDebt"],
  operatingCashFlow: ["NetCashProvidedByUsedInOperatingActivities"],
  capex: ["PaymentsToAcquirePropertyPlantAndEquipment"],
  dividendsPerShare: ["CommonStockDividendsPerShareDeclared", "CommonStockDividendsPerShareCashPaid"],
};

/** ifrs-full fallbacks for 20-F filers (lines not listed have none). */
export const IFRS_TAGS: Readonly<Partial<Record<FaLine, readonly string[]>>> = {
  revenue: ["Revenue"],
  netIncome: ["ProfitLoss"],
  epsDiluted: ["DilutedEarningsLossPerShare"],
  totalAssets: ["Assets"],
  totalLiabilities: ["Liabilities"],
  equity: ["Equity"],
  cash: ["CashAndCashEquivalents"],
  operatingCashFlow: ["CashFlowsFromUsedInOperatingActivities"],
};

/** Candidate (taxonomy, tag) pairs for a line, us-gaap first. */
export function candidateTags(line: FaLine): { taxonomy: "us-gaap" | "ifrs-full"; tag: string }[] {
  return [
    ...US_GAAP_TAGS[line].map((tag) => ({ taxonomy: "us-gaap" as const, tag })),
    ...(IFRS_TAGS[line] ?? []).map((tag) => ({ taxonomy: "ifrs-full" as const, tag })),
  ];
}

export const DEI_SHARES_TAG = "EntityCommonStockSharesOutstanding";

const FORMS: ReadonlySet<string> = new Set(["10-K", "10-K/A", "10-Q", "10-Q/A", "20-F", "20-F/A", "40-F"]);
const DAY_MS = 86_400_000;
const MAX_ANNUAL = 10;
const MAX_QUARTERLY = 12;

type UnitKind = "money" | "perShare" | "shares";
const UNIT_KIND: Readonly<Record<FaLine, UnitKind>> = {
  revenue: "money", grossProfit: "money", operatingIncome: "money", netIncome: "money",
  epsDiluted: "perShare", dilutedShares: "shares", cash: "money", totalAssets: "money",
  totalLiabilities: "money", equity: "money", longTermDebt: "money", operatingCashFlow: "money",
  capex: "money", dividendsPerShare: "perShare",
};

/** A fetched concept for one candidate tag. */
export interface Candidate {
  taxonomy: string;
  tag: string;
  concept: SecConcept;
}

export interface ReduceInput {
  /** Fetched candidates per line, in preference order. Missing or empty lines have no data. */
  candidates: Partial<Record<FaLine, Candidate[]>>;
  /** dei EntityCommonStockSharesOutstanding concept, if fetched. */
  dei?: SecConcept | null;
  entityName?: string | null;
}

export type Reduced = Pick<
  FundamentalsResponse,
  "entityName" | "currency" | "taxonomy" | "tags" | "annual" | "quarterly" | "sharesOutstanding"
>;

interface Point {
  val: number;
  filed: string;
  form: string;
}
/** Earliest-filed fact for an end date: its fy/fp name the period when it is the filing's own period. */
interface LabelHint {
  filed: string;
  fy: number | null;
  fp: string | null;
}

interface Series {
  tag: string;
  taxonomy: string;
  /** Latest end date over all usable facts (the coverage measure). */
  maxEnd: string;
  annual: Map<string, Point & { start: string }>;
  quarter: Map<string, Point & { start: string }>;
  ytd9: Map<string, Point & { start: string }>;
  instant: Map<string, Point>;
}

const day = (iso: string): number => Date.parse(iso) / DAY_MS;
const isCurrency = (u: string): boolean => /^[A-Z]{3}$/.test(u);

function pickUnit(units: Record<string, SecFact[]>, kind: UnitKind, currency: string | null): SecFact[] | null {
  const keys = Object.keys(units);
  let key: string | undefined;
  if (kind === "money") key = currency !== null && units[currency] ? currency : keys.find(isCurrency);
  else if (kind === "perShare") {
    key = currency !== null && units[`${currency}/shares`] ? `${currency}/shares` : keys.find((k) => /^[A-Z]{3}\/shares$/.test(k));
  } else key = units["shares"] ? "shares" : keys.find((k) => k.toLowerCase().includes("shares"));
  const facts = key === undefined ? undefined : units[key];
  return Array.isArray(facts) ? facts : null;
}

/** The reporting currency: USD when any monetary concept has it, else the first currency unit seen. */
function chooseCurrency(input: ReduceInput): string | null {
  let first: string | null = null;
  for (const line of FA_LINES) {
    if (UNIT_KIND[line] === "shares") continue;
    for (const cand of input.candidates[line] ?? []) {
      for (const u of Object.keys(cand.concept.units ?? {})) {
        const cur = UNIT_KIND[line] === "perShare" ? (/^([A-Z]{3})\/shares$/.exec(u)?.[1] ?? null) : isCurrency(u) ? u : null;
        if (cur === "USD") return "USD";
        first ??= cur;
      }
    }
  }
  return first;
}

function put<V extends Point>(map: Map<string, V>, end: string, p: V): void {
  const old = map.get(end);
  if (!old || p.filed >= old.filed) map.set(end, p);
}

function buildSeries(
  cand: Candidate,
  line: FaLine,
  currency: string | null,
  hints: { annual: Map<string, LabelHint>; quarter: Map<string, LabelHint> },
): Series | null {
  const facts = pickUnit(cand.concept.units ?? {}, UNIT_KIND[line], currency);
  if (!facts) return null;
  const flow = FA_KIND[line] === "flow";
  const s: Series = { tag: cand.tag, taxonomy: cand.taxonomy, maxEnd: "", annual: new Map(), quarter: new Map(), ytd9: new Map(), instant: new Map() };
  for (const f of facts) {
    if (!f || typeof f.end !== "string" || typeof f.val !== "number" || !Number.isFinite(f.val)) continue;
    if (typeof f.form !== "string" || !FORMS.has(f.form)) continue;
    const filed = typeof f.filed === "string" ? f.filed : "";
    const p: Point = { val: f.val, filed, form: f.form };
    if (!flow) {
      if (f.start) continue;
      put(s.instant, f.end, p);
    } else {
      if (!f.start) continue;
      const days = day(f.end) - day(f.start);
      let target: Map<string, Point & { start: string }> | null = null;
      let hintMap: Map<string, LabelHint> | null = null;
      if (days >= 350 && days <= 380) [target, hintMap] = [s.annual, hints.annual];
      else if (days >= 80 && days <= 100) [target, hintMap] = [s.quarter, hints.quarter];
      else if (days >= 260 && days <= 280) target = s.ytd9;
      if (!target) continue;
      put(target, f.end, { ...p, start: f.start });
      if (hintMap) {
        const h = hintMap.get(f.end);
        if (!h || (filed !== "" && (h.filed === "" || filed < h.filed))) {
          hintMap.set(f.end, { filed, fy: typeof f.fy === "number" ? f.fy : null, fp: typeof f.fp === "string" ? f.fp : null });
        }
      }
    }
    if (f.end > s.maxEnd) s.maxEnd = f.end;
  }
  return s.maxEnd === "" ? null : s;
}

/** Rounded so a derived value does not carry binary noise. */
const minus = (a: number, b: number): number => Number((a - b).toFixed(6));

/** [lo, hi] days before `end` in which a period ending earlier counts as the previous period. */
function previousEnd(map: Map<string, unknown>, end: string, lo = 80, hi = 100): string | null {
  const e = day(end);
  for (const k of map.keys()) {
    const d = e - day(k);
    if (d >= lo && d <= hi) return k;
  }
  return null;
}

interface Derived {
  val: number;
  filed: string;
  form: string;
}

/** Q4 for the year ending `end`: FY minus the 9M YTD, else FY minus Q1+Q2+Q3. Null when not computable. */
function deriveQ4(s: Series, end: string): Derived | null {
  const fy = s.annual.get(end);
  if (!fy) return null;
  const ytdEnd = previousEnd(s.ytd9, end);
  const ytd = ytdEnd ? s.ytd9.get(ytdEnd) : undefined;
  if (ytd && Math.abs(day(ytd.start) - day(fy.start)) <= 20) {
    return { val: minus(fy.val, ytd.val), filed: fy.filed > ytd.filed ? fy.filed : ytd.filed, form: fy.form };
  }
  const q3 = previousEnd(s.quarter, end);
  const q2 = q3 ? previousEnd(s.quarter, q3) : null;
  const q1 = q2 ? previousEnd(s.quarter, q2) : null;
  if (q1 && q2 && q3) {
    const parts = [q1, q2, q3].map((k) => s.quarter.get(k) as Point);
    const sum = parts.reduce((t, p) => t + p.val, 0);
    return { val: minus(fy.val, sum), filed: fy.filed, form: fy.form };
  }
  return null;
}

const QN = /^Q([1-4])$/;

function labelAnnual(end: string, hint: LabelHint | undefined): { label: string; fiscalYear: number } {
  const fiscalYear = hint && hint.fy !== null && (hint.fp === "FY" || hint.fp === null) ? hint.fy : Number(end.slice(0, 4));
  return { label: `FY${fiscalYear}`, fiscalYear };
}

function labelQuarter(end: string, hint: LabelHint | undefined): { label: string; fiscalYear: number; fiscalQuarter: number } {
  let q: number | null = null;
  if (hint?.fp) q = hint.fp === "FY" ? 4 : Number(QN.exec(hint.fp)?.[1] ?? NaN) || null;
  const fiscalYear = q !== null && hint && hint.fy !== null ? hint.fy : Number(end.slice(0, 4));
  const quarter = q ?? Math.ceil(Number(end.slice(5, 7)) / 3);
  return { label: `Q${quarter} FY${fiscalYear}`, fiscalYear, fiscalQuarter: quarter };
}

/** Reduces fetched companyconcept documents to the compact summary. Pure. */
export function reduceFundamentals(input: ReduceInput): Reduced {
  const currency = chooseCurrency(input);
  const hints = { annual: new Map<string, LabelHint>(), quarter: new Map<string, LabelHint>() };
  const chosen = new Map<FaLine, Series>();
  for (const line of FA_LINES) {
    let best: Series | null = null;
    for (const cand of input.candidates[line] ?? []) {
      const s = buildSeries(cand, line, currency, hints);
      if (s && (!best || s.maxEnd > best.maxEnd)) best = s;
    }
    if (best) chosen.set(line, best);
  }

  // Period ends come from the flow lines; stock lines are read at those dates.
  const annualEnds = new Set<string>();
  const quarterEnds = new Set<string>();
  const q4Ends = new Set<string>();
  for (const [line, s] of chosen) {
    if (FA_KIND[line] !== "flow") continue;
    for (const end of s.annual.keys()) annualEnds.add(end);
    for (const end of s.quarter.keys()) quarterEnds.add(end);
    if (line !== "dilutedShares") {
      for (const end of s.annual.keys()) if (!s.quarter.has(end) && deriveQ4(s, end)) q4Ends.add(end);
    }
  }
  for (const end of q4Ends) quarterEnds.add(end);

  const annualSorted = [...annualEnds].sort().slice(-MAX_ANNUAL);
  const quarterSorted = [...quarterEnds].sort().slice(-MAX_QUARTERLY);

  const build = (end: string, annual: boolean): FaPeriod => {
    const values: FaPeriod["values"] = {};
    const derived: FaLine[] = [];
    let start: string | null = null;
    let form = "";
    let filed = "";
    const note = (p: { form: string; filed: string }) => {
      if (p.filed > filed || form === "") [form, filed] = [p.form, p.filed];
    };
    for (const line of FA_LINES) {
      const s = chosen.get(line);
      let v: number | null = null;
      if (s) {
        if (FA_KIND[line] === "stock") {
          const p = s.instant.get(end);
          if (p) {
            v = p.val;
            note(p);
          }
        } else {
          const p = (annual ? s.annual : s.quarter).get(end);
          if (p) {
            v = p.val;
            start ??= p.start;
            note(p);
          } else if (!annual && line !== "dilutedShares" && s.annual.has(end)) {
            const d = deriveQ4(s, end);
            if (d) {
              v = d.val;
              derived.push(line);
              note(d);
            }
          }
        }
      }
      values[line] = v;
    }
    const quarterLabels =
      annual ? null : q4Ends.has(end) && !hints.quarter.has(end) ? deriveQ4Label(end, hints.annual.get(end)) : labelQuarter(end, hints.quarter.get(end));
    const labels = quarterLabels ?? labelAnnual(end, hints.annual.get(end));
    return {
      label: labels.label,
      fiscalYear: labels.fiscalYear,
      fiscalQuarter: quarterLabels ? quarterLabels.fiscalQuarter : null,
      start,
      end,
      form,
      filed,
      values,
      ...(derived.length > 0 ? { derived } : {}),
    };
  };

  const tags: Partial<Record<FaLine, string>> = {};
  const taxCount = new Map<string, number>();
  for (const [line, s] of chosen) {
    tags[line] = s.tag;
    taxCount.set(s.taxonomy, (taxCount.get(s.taxonomy) ?? 0) + 1);
  }
  let taxonomy: string | null = null;
  let top = 0;
  for (const t of ["us-gaap", ...taxCount.keys()]) {
    const n = taxCount.get(t) ?? 0;
    if (n > top) [taxonomy, top] = [t, n];
  }

  return {
    entityName: firstEntityName(input) ?? input.dei?.entityName ?? input.entityName ?? null,
    currency: chosen.size > 0 ? currency : null,
    taxonomy,
    tags,
    annual: annualSorted.map((e) => build(e, true)),
    quarterly: quarterSorted.map((e) => build(e, false)),
    sharesOutstanding: latestShares(input.dei ?? null),
  };
}

/** A Q4 that exists only as FY minus 9M takes its year from the annual period. */
function deriveQ4Label(end: string, hint: LabelHint | undefined): { label: string; fiscalYear: number; fiscalQuarter: number } {
  const { fiscalYear } = labelAnnual(end, hint);
  return { label: `Q4 FY${fiscalYear}`, fiscalYear, fiscalQuarter: 4 };
}

function firstEntityName(input: ReduceInput): string | null {
  for (const line of FA_LINES) {
    for (const c of input.candidates[line] ?? []) if (c.concept.entityName) return c.concept.entityName;
  }
  return null;
}

/** Latest end date; ties go to the latest filed, then the larger value. */
export function latestShares(dei: SecConcept | null): { value: number; asOf: string } | null {
  const facts = dei?.units?.["shares"];
  if (!Array.isArray(facts)) return null;
  let best: SecFact | null = null;
  for (const f of facts) {
    if (!f || typeof f.end !== "string" || typeof f.val !== "number" || !Number.isFinite(f.val) || f.val <= 0) continue;
    if (typeof f.form !== "string" || !FORMS.has(f.form)) continue;
    if (
      !best ||
      f.end > best.end ||
      (f.end === best.end && ((f.filed ?? "") > (best.filed ?? "") || ((f.filed ?? "") === (best.filed ?? "") && f.val > best.val)))
    ) {
      best = f;
    }
  }
  return best ? { value: best.val, asOf: best.end } : null;
}

/** Latest end date among a concept's facts in accepted forms (null when none), used to decide whether to try more fallbacks. */
export function latestEnd(concept: SecConcept | null, line: FaLine, currency: string | null = null): string | null {
  if (!concept?.units) return null;
  const facts = pickUnit(concept.units, UNIT_KIND[line], currency);
  if (!facts) return null;
  let max: string | null = null;
  for (const f of facts) {
    if (f && typeof f.end === "string" && typeof f.form === "string" && FORMS.has(f.form) && (max === null || f.end > max)) max = f.end;
  }
  return max;
}
