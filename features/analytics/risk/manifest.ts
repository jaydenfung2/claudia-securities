import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "RISK",
  aliases: ["VAR"],
  title: "Portfolio risk & stress",
  description:
    "Portfolio Value at Risk (Historical, Parametric, Monte Carlo), CVaR, factor stress testing, liquidity days-to-exit, and shared D1 risk limits.",
  group: "analytics",
  menuCategory: "Analytics",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Overview", page: () => import("./pages/Overview") },
    FACTOR: { title: "Factor Model", page: () => import("./pages/Factor") },
    STRESS: { title: "Stress Tests", page: () => import("./pages/Stress") },
    LIQ: { title: "Liquidity", page: () => import("./pages/Liquidity") },
  },
  options: { days: "string", conf: "string", from: "string", to: "string" },
  examples: ["RISK", "RISK FACTOR", "RISK STRESS", "RISK LIQ", "RISK conf=99 days=252"],
  api: "./api",
  reads: ["positions", "securities", "market"],
  writes: ["risk_limits"],
  minRole: "view",
});
