import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "CORP",
  aliases: ["CA"],
  title: "Corporate actions & NAV",
  description:
    "Records splits, dividends and ticker changes, projects dividend payouts from current positions, and maintains the daily portfolio NAV ledger.",
  group: "operations",
  menuCategory: "Operations",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Actions", page: () => import("./pages/Actions") },
    DIV: { title: "Dividends", page: () => import("./pages/Dividends") },
    NAV: { title: "NAV Ledger", page: () => import("./pages/NavLedger") },
  },
  options: { type: "string" },
  examples: ["CORP", "CORP NVDA", "CORP DIV", "CORP NAV"],
  reads: ["securities", "positions", "portfolio"],
  writes: ["corporate_actions", "nav_history"],
  minRole: "view",
});
