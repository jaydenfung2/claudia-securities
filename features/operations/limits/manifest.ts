import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "LIMITS",
  aliases: ["LIM"],
  title: "Risk & mandate limits",
  description:
    "Centralised limit administration separating live actual portfolio limits (drawdown, volatility, Sharpe, alpha, exposure, concentration, cash, beta) from historical and model testing limits (VaR, backcast drawdown, liquidation days).",
  group: "operations",
  menuCategory: "Operations",
  menuOrder: 25,
  keywords: ["limits", "limit", "lim", "mandate", "breach", "var", "drawdown", "sharpe", "beta", "actual", "historical", "testing"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "All Limits", page: () => import("./pages/AllLimits") },
    ACTUAL: { title: "Actual Limits", page: () => import("./pages/ActualLimits") },
    HIST: { title: "Historical Limits", page: () => import("./pages/HistLimits") },
  },
  options: {},
  examples: ["LIMITS", "LIMITS ACTUAL", "LIMITS HIST", "LIM"],
  reads: ["portfolios", "positions", "trades", "risk_limits", "market"],
  writes: ["risk_limits"],
  minRole: "view",
});
