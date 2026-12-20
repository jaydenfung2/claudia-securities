import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "MACRO",
  aliases: ["MCR"],
  title: "Macro & rates",
  description:
    "US Treasury yield curve (1M to 30Y), 2s10s/3m10y spreads, US Fiscal Data, optional FRED inflation and credit indicators, FX monitor, and shared team macro regime notes.",
  group: "analytics",
  menuCategory: "Analytics",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Overview", page: () => import("./pages/Overview") },
    YIELDS: { title: "Yield Curve", page: () => import("./pages/Yields") },
    FX: { title: "FX Rates", page: () => import("./pages/Fx") },
  },
  options: { pair: "string" },
  examples: ["MACRO", "MACRO YIELDS", "MACRO FX", "MACRO FX pair=GBPUSD"],
  api: "./api",
  reads: ["market"],
  writes: ["macro_notes"],
  minRole: "view",
});
