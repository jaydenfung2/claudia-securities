import { add, formatDecimal, mul, parseDecimal, ZERO, type Decimal } from "@shared/decimal";
import { Amount, type Column, type SortState, type TotalsRow } from "@shared/ui";
import type { Position } from "@shared/api";

/** Quantity times average cost, exact, in the security's currency. */
export function costOf(p: Pick<Position, "quantity" | "avgCost">): Decimal {
  return mul(parseDecimal(p.quantity), parseDecimal(p.avgCost));
}

const text = (d: Decimal): string => formatDecimal(d);

export function sortFromOption(value: string | undefined): SortState {
  switch (value) {
    case "qty":
      return { key: "quantity", dir: "desc" };
    case "cost":
      return { key: "cost", dir: "desc" };
    case "pnl":
      return { key: "realisedPnl", dir: "desc" };
    default:
      return { key: "symbol", dir: "asc" };
  }
}

export const holdingColumns: Column<Position>[] = [
  { key: "symbol", header: "Symbol", render: (p) => p.symbol, sortValue: (p) => p.symbol },
  { key: "exchange", header: "Exchange", render: (p) => p.exchange, sortValue: (p) => p.exchange },
  { key: "name", header: "Name", render: (p) => p.name, sortValue: (p) => p.name },
  { key: "currency", header: "Ccy", render: (p) => p.currency, sortValue: (p) => p.currency },
  { key: "quantity", header: "Quantity", numeric: true, render: (p) => <Amount kind="qty" value={p.quantity} />, sortValue: (p) => Number(p.quantity) },
  { key: "avgCost", header: "Avg cost", numeric: true, render: (p) => <Amount kind="price" value={p.avgCost} />, sortValue: (p) => Number(p.avgCost) },
  { key: "cost", header: "Cost", numeric: true, render: (p) => <Amount kind="money" value={text(costOf(p))} />, sortValue: (p) => Number(text(costOf(p))) },
  { key: "realisedPnl", header: "Realised P&L", numeric: true, render: (p) => <Amount kind="money" value={p.realisedPnl} signed colour />, sortValue: (p) => Number(p.realisedPnl) },
];

/** One totals row per currency (no FX yet). Cost is the key total. */
export function totalsByCurrency(rows: Position[]): TotalsRow[] {
  const sums = new Map<string, { cost: Decimal; pnl: Decimal }>();
  for (const p of rows) {
    const s = sums.get(p.currency) ?? { cost: ZERO, pnl: ZERO };
    sums.set(p.currency, { cost: add(s.cost, costOf(p)), pnl: add(s.pnl, parseDecimal(p.realisedPnl)) });
  }
  return [...sums.entries()]
    .sort(([a], [b]) => a.localeCompare(b))
    .map(([ccy, s]) => ({
      key: ccy,
      accent: ["cost"],
      cells: {
        symbol: `Total ${ccy}`,
        currency: ccy,
        cost: <Amount kind="money" value={text(s.cost)} />,
        realisedPnl: <Amount kind="money" value={text(s.pnl)} signed colour />,
      },
    }));
}
