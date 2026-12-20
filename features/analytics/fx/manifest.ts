import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "FX",
  aliases: ["CURR"],
  title: "FX Analytics",
  description:
    "G10 and EM spot board, interactive cross-rate triangulation matrix, FX history and realised volatility analytics, live keyless G5 sovereign yield curves (USD/EUR/GBP/JPY/CAD) with CIP-implied forwards and carry, and portfolio GBP FX exposure sensitivity.",
  group: "analytics",
  menuCategory: "Macro & FX",
  menuOrder: 20,
  keywords: ["currency", "forex", "carry", "forward", "cip", "yield curve", "sovereign", "gilt", "bund", "jgb", "ecb", "boe", "mof", "boc"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Spot", page: () => import("./pages/Spot") },
    HIST: { title: "History", page: () => import("./pages/History") },
    RATES: { title: "Rates & Carry", page: () => import("./pages/Rates") },
    EXP: { title: "Exposure", page: () => import("./pages/Exposure") },
  },
  options: {
    pair: "string",
    range: "string",
    base: "string",
    quote: "string",
  },
  examples: [
    "FX",
    "CURR",
    "FX HIST pair=GBPUSD range=1Y",
    "FX RATES base=GBP quote=USD",
    "FX EXP",
  ],
  reads: ["market", "portfolio"],
  writes: [],
  minRole: "view",
});
