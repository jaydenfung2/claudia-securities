import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "OPTS",
  aliases: ["OPT"],
  title: "Options analytics",
  description:
    "15-minute delayed US equity and ETF options chains (bid/ask, OI, IV, Greeks, expected move, max pain), IV skew/term structure charts, and multi-leg strategy payoff builder.",
  group: "analytics",
  menuCategory: "Analytics",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Chain", page: () => import("./pages/Chain") },
    SKEW: { title: "IV & Skew", page: () => import("./pages/Skew") },
    CALC: { title: "Strategy Calc", page: () => import("./pages/Calc") },
  },
  options: { exp: "string", side: "string", range: "string", view: "string" },
  examples: ["OPTS NVDA", "OPTS SPY side=put", "OPTS NVDA SKEW", "OPTS NVDA CALC"],
  api: "./api",
  reads: ["securities"],
  writes: ["opts_strategies"],
  minRole: "view",
});
