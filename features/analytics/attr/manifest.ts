import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "ATTR",
  aliases: ["PERF"],
  title: "Performance & attribution",
  description:
    "Time-weighted and money-weighted portfolio returns, drawdowns, monthly return matrices, Brinson-Hood-Beebower attribution, custom benchmark configs and gross/net exposure analytics.",
  group: "analytics",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Summary", page: () => import("./pages/Summary") },
    BRINS: { title: "Brinson", page: () => import("./pages/Brinson") },
    EXPOS: { title: "Exposure", page: () => import("./pages/Exposure") },
  },
  options: { bench: "string", range: "string" },
  examples: ["ATTR", "ATTR bench=SPY", "ATTR BRINS", "ATTR EXPOS"],
  api: "./api",
  reads: ["positions", "trades", "securities", "market"],
  writes: ["attr_benchmarks"],
  minRole: "view",
});
