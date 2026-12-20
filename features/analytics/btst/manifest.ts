import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "BTST",
  aliases: ["BACK"],
  title: "Strategy backtester",
  description:
    "Client-side quantitative strategy and portfolio backtester with allocation modes, rebalance schedules, turnover drag, drawdown analysis, in-sample/out-of-sample splits and shared D1 strategy presets.",
  group: "analytics",
  menuCategory: "Analytics",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Run", page: () => import("./pages/Run") },
    STATS: { title: "Stats", page: () => import("./pages/Stats") },
    SAVED: { title: "Saved", page: () => import("./pages/SavedStrategies") },
  },
  options: { mode: "string", freq: "string" },
  examples: ["BTST", "BTST STATS", "BTST SAVED", "BTST mode=equal_weight freq=monthly"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["btst_strategies"],
  minRole: "view",
});
