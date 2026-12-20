import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "ALERT",
  aliases: ["ALRT"],
  title: "Alerts & triggers",
  description:
    "Price, valuation, filing, and portfolio risk alert rules with cooldown deduplication and an acknowledged event log.",
  group: "operations",
  menuCategory: "Operations",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Active", page: () => import("./pages/Active") },
    LOG: { title: "Log", page: () => import("./pages/Log") },
  },
  options: { symbol: "string", unacked: "string" },
  examples: ["ALERT", "ALERT NVDA", "ALERT LOG"],
  api: "./api",
  reads: ["securities", "positions", "market"],
  writes: ["alert_rules", "alert_events"],
  minRole: "view",
});
