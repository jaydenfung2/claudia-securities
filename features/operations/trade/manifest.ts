import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "TRADE",
  aliases: ["BOOK"],
  title: "Paper trade ticket & blotter",
  description:
    "Fast paper execution ticket with live quote and FX autofill, synced sizing modes, foreign cash settlement, pre-trade impact checks, FX conversions, and audit blotter.",
  group: "operations",
  menuCategory: "Operations",
  menuOrder: 1,
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "New trade", page: () => import("./pages/Book") },
    SIGN: { title: "Sign-off", page: () => import("./pages/SignOff") },
    FX: { title: "FX Trade", page: () => import("./pages/FxTrade") },
    BLOTTER: { title: "Blotter", page: () => import("./pages/Blotter") },
    CANCELLED: { title: "Cancelled", page: () => import("./pages/Cancelled") },
  },
  options: { date: "string", side: "string", qty: "string" },
  examples: ["TRADE", "TRADE SIGN", "TRADE MSFT", "TRADE MSFT side=short qty=10", "TRADE FX", "TRADE BLOTTER", "TRADE CANCELLED"],
  reads: ["securities", "trades", "positions", "market"],
  writes: ["trades", "positions", "securities"],
  minRole: "view",
});
