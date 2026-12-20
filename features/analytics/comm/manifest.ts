import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "COMM",
  aliases: ["CMDTY"],
  title: "Commodities",
  description:
    "Energy, metals, and agriculture futures monitor with multi-horizon returns, volatility, 52-week ranges, macro ratios (Copper/Gold, Gold/Silver, Oil/Gold) with optional 10Y breakeven inflation, and OLS portfolio commodity betas.",
  group: "analytics",
  menuCategory: "Macro & FX",
  menuOrder: 35,
  keywords: [
    "commodities",
    "commodity",
    "futures",
    "oil",
    "wti",
    "brent",
    "natgas",
    "gold",
    "silver",
    "copper",
    "platinum",
    "corn",
    "wheat",
    "soybeans",
    "beta",
    "ratio",
  ],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Board", page: () => import("./pages/Board") },
    RATIOS: { title: "Ratios", page: () => import("./pages/Ratios") },
    BETA: { title: "Beta", page: () => import("./pages/Beta") },
  },
  options: {
    range: "string",
  },
  examples: ["COMM", "CMDTY", "COMM range=1Y", "COMM RATIOS", "COMM BETA"],
  reads: ["portfolios", "positions", "market"],
  writes: [],
  minRole: "view",
});
