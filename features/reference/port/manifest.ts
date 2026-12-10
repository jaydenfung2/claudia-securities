import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "PORT",
  aliases: [],
  title: "Portfolio holdings",
  description:
    "Shows what the fund holds right now: positions, cost and realised P&L. Live value and unrealised P&L come once prices arrive.",
  group: "reference",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Holdings", page: () => import("./pages/Holdings") },
    CLOSED: { title: "Closed", page: () => import("./pages/Closed") },
    TRADES: { title: "Trades", page: () => import("./pages/Trades") },
  },
  options: { sort: "string" },
  examples: ["PORT", "PORT MSFT", "PORT TRADES", "PORT MSFT TRADES", "PORT CLOSED sort=pnl"],
  reads: ["positions", "trades", "securities"],
  writes: [],
  minRole: "view",
});
