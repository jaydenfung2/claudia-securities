import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "DATA",
  aliases: ["PRICE", "HEALTH"],
  title: "Data health, pricing & reconciliation",
  description:
    "Consolidated administrative console monitoring all 18 external data sources, local IndexedDB sync health, Twelve Data credit usage, portfolio and London (XLON) automatic pricing with manual overrides, and security-master reconciliation checks.",
  group: "operations",
  menuCategory: "Operations",
  menuOrder: 3,
  keywords: ["data", "health", "pricing", "prices", "reconcile", "recon", "sources", "xlon", "london", "gbx", "cache", "sync", "logs"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Data Health", page: () => import("./pages/Overview") },
    PRICING: { title: "Pricing", page: () => import("./pages/Pricing") },
    RECON: { title: "Reconcile", page: () => import("./pages/Reconcile") },
    LOGS: { title: "Check Logs", page: () => import("./pages/CheckLogs") },
  },
  options: { filter: "string" },
  examples: ["DATA", "DATA PRICING", "DATA PRICING filter=xlon", "DATA RECON", "DATA LOGS"],
  reads: ["portfolios", "positions", "securities", "trades", "market", "users"],
  writes: ["prices_daily"],
  minRole: "view",
});
