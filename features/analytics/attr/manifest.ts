import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "ATTR",
  aliases: ["PERF"],
  title: "Performance & attribution",
  description:
    "Time-weighted and money-weighted portfolio returns, drawdowns, monthly return matrices, Brinson-Hood-Beebower attribution, custom benchmark configs and gross/net exposure analytics.",
  group: "analytics",
  menuCategory: "Portfolio",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Summary", page: () => import("./pages/Summary") },
    FACTOR: { title: "Factor Attr", page: () => import("./pages/FactorAttr") },
    BRINS: { title: "Brinson", page: () => import("./pages/Brinson") },
    EXPOS: { title: "Exposure", page: () => import("./pages/Exposure") },
  },
  options: { bench: "string", range: "string", from: "string", to: "string" },
  examples: ["ATTR", "ATTR FACTOR", "ATTR range=CUSTOM from=2026-10-01 to=2026-11-30", "ATTR bench=SPY", "ATTR BRINS", "ATTR EXPOS"],
  api: "./api",
  reads: ["positions", "trades", "securities", "market"],
  writes: ["attr_benchmarks"],
  minRole: "view",
});
