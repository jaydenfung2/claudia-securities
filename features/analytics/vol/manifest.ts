import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "VOL",
  aliases: ["VIX"],
  title: "Volatility regime & book vol",
  description:
    "Live VIX/VIX3M term-structure regime monitor, VVIX/SKEW percentile context, vol-targeting gross exposure calculator, and portfolio implied vs realised vol comparison.",
  group: "analytics",
  menuCategory: "Risk & Hedging",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Regime", page: () => import("./pages/Regime") },
    BOOK: { title: "Book Vol", page: () => import("./pages/BookVol") },
  },
  options: { target: "string" },
  examples: ["VOL", "VIX", "VOL target=12", "VOL BOOK", "VOL AAPL BOOK"],
  reads: ["portfolios", "positions", "market"],
  writes: [],
  minRole: "view",
});
