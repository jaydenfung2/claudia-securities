import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "PORT",
  aliases: [],
  title: "Portfolio holdings & dashboard",
  description:
    "Shows portfolio NAV, free cash, short proceeds, foreign cash, gross and net exposure, allocation visualisers, benchmark chart, long/short holdings with quick trade actions, and settings.",
  group: "reference",
  menuCategory: "Portfolio",
  menuOrder: 1,
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Holdings", page: () => import("./pages/Holdings") },
    CLOSED: { title: "Closed", page: () => import("./pages/Closed") },
    TRADES: { title: "Trades", page: () => import("./pages/Trades") },
    SETTINGS: { title: "Settings", page: () => import("./pages/Settings") },
  },
  options: { sort: "string" },
  examples: ["PORT", "PORT MSFT", "PORT TRADES", "PORT SETTINGS", "PORT CLOSED sort=pnl", "PORT sort=value"],
  reads: ["positions", "trades", "securities", "market"],
  writes: ["portfolios"],
  minRole: "view",
});
