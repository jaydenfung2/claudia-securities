import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "DCF",
  aliases: ["VAL"],
  title: "Valuation & DCF",
  description:
    "Discounted cash flow valuation with 5-year and 10-year projections, WACC build-up, reverse DCF, sensitivity matrices, football field range, and shared team models.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Model", page: () => import("./pages/Model") },
    SENS: { title: "Sensitivity", page: () => import("./pages/Sensitivity") },
    FIELD: { title: "Football Field", page: () => import("./pages/FootballField") },
  },
  options: { years: "string", model: "string", erp: "string", tg: "string", wacc: "string" },
  examples: ["DCF", "DCF NVDA", "DCF NVDA SENS", "DCF NVDA FIELD", "DCF NVDA years=10"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["dcf_models"],
  minRole: "view",
});
