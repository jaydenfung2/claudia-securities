import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "EQS",
  aliases: ["SCAN"],
  title: "Equity screener",
  description:
    "Multi-factor equity screener and cross-sectional factor ranker across fund securities and preset universes, with composable metric rules, Value/Quality/Growth/Momentum/Low-Vol weighting, CSV export, and shared D1 saved screens.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Screen", page: () => import("./pages/Screen") },
    FACTOR: { title: "Factor Rank", page: () => import("./pages/FactorRank") },
    SAVED: { title: "Saved", page: () => import("./pages/SavedScreens") },
  },
  options: { screen: "string", universe: "string" },
  examples: ["EQS", "EQS FACTOR", "EQS SAVED"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["eqs_screens"],
  minRole: "view",
});
