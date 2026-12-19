import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "RISK",
  aliases: ["VAR"],
  title: "Portfolio risk & stress",
  description:
    "Portfolio Value at Risk (Historical, Parametric, Monte Carlo), CVaR, factor stress testing, liquidity days-to-exit, and shared D1 risk limits.",
  group: "analytics",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Overview", page: () => import("./pages/Overview") },
    STRESS: { title: "Stress Tests", page: () => import("./pages/Stress") },
    LIQ: { title: "Liquidity", page: () => import("./pages/Liquidity") },
  },
  options: { days: "string", conf: "string" },
  examples: ["RISK", "RISK STRESS", "RISK LIQ", "RISK conf=99 days=252"],
  api: "./api",
  reads: ["positions", "securities", "market"],
  writes: ["risk_limits"],
  minRole: "view",
});
