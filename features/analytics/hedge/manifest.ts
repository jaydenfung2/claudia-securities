import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "HEDGE",
  aliases: ["HDG"],
  title: "Hedge analytics",
  description:
    "Computes realized beta, R-squared, hedge ratios, correlation matrices, downside stress tests, and Black-Scholes protective put, collar and pair hedge payoffs.",
  group: "analytics",
  menuCategory: "Analytics",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Sizing", page: () => import("./pages/Overview") },
    CORR: { title: "Correlation", page: () => import("./pages/Corr") },
    PAYOFF: { title: "Payoff", page: () => import("./pages/Payoff") },
  },
  options: { bench: "string", days: "string", structure: "string", notional: "string" },
  examples: ["HEDGE", "HEDGE NVDA", "HEDGE NVDA bench=SMH days=252", "HEDGE CORR", "HEDGE NVDA PAYOFF structure=collar"],
  api: "./api",
  reads: ["positions", "securities", "market"],
  writes: ["hedge_scenarios"],
  minRole: "view",
});
