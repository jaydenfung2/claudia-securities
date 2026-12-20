import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "CASH",
  aliases: ["FUND"],
  title: "Cash balances, settlement ladder & FX sweep",
  description:
    "Aggregates free cash, segregated short proceeds, and foreign currency cash positions in GBP, tracks T+1/T+2 unsettled trade settlement flows, and suggests FX sweeps to cover negative foreign cash legs.",
  group: "operations",
  menuCategory: "Portfolio & Execution",
  keywords: ["cash", "liquidity", "settlement", "sweep", "fx", "margin", "proceeds", "buffer"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Balances", page: () => import("./pages/Balances") },
    SETTLE: { title: "Settlement", page: () => import("./pages/Settlement") },
    SWEEP: { title: "Sweep", page: () => import("./pages/Sweep") },
  },
  options: { ccy: "string" },
  examples: ["CASH", "CASH ccy=USD", "CASH SETTLE", "CASH SWEEP"],
  reads: ["portfolios", "positions", "trades", "market"],
  writes: [],
  minRole: "view",
});
