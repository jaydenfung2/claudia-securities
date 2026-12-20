import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "AUDIT",
  aliases: ["LOG"],
  title: "Audit log & change diff inspector",
  description:
    "Queries the append-only D1 audit_log table with user, table, action, date range, and text filters, displaying UK timestamps and a side-by-side before/after JSON diff inspector.",
  group: "operations",
  menuCategory: "Portfolio & Execution",
  keywords: ["audit", "log", "history", "diff", "compliance", "changes", "trail"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Log", page: () => import("./pages/Log") },
  },
  options: { table: "string", user: "string", action: "string" },
  examples: ["AUDIT", "AUDIT table=trades", "AUDIT user=JF action=create", "LOG table=portfolios"],
  reads: ["audit_log"],
  writes: [],
  minRole: "view",
});
