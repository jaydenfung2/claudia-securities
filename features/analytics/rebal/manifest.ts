import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "REBAL",
  aliases: ["ALLOC"],
  title: "Rebalancer & optimizer",
  description:
    "Live portfolio drift tracking against saved target models, mean-variance/risk-parity/Black-Litterman optimization with efficient frontier, and FIFO/LIFO/HIFO tax-lot reporting with wash-sale alerts.",
  group: "analytics",
  menuCategory: "Portfolio",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Drift", page: () => import("./pages/Drift") },
    OPT: { title: "Optimizer", page: () => import("./pages/Optimize") },
    TAX: { title: "Tax Lots", page: () => import("./pages/TaxLots") },
  },
  options: { method: "string", model: "string" },
  examples: ["REBAL", "REBAL OPT", "REBAL TAX method=LIFO"],
  api: "./api",
  reads: ["positions", "trades", "securities", "market"],
  writes: ["rebal_models"],
  minRole: "view",
});
