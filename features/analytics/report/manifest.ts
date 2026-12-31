import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "REPORT",
  aliases: ["TEAR"],
  title: "Fund tearsheet",
  description:
    "Investor-ready portfolio tearsheet with NAV vs benchmark curve, monthly return matrix, top long/short holdings, gross/net/sector/currency exposure, selectable PM commentary, and Markdown or printable HTML export.",
  group: "analytics",
  menuCategory: "Portfolio",
  keywords: ["report", "tearsheet", "tear", "weekly", "investor", "letter", "pdf", "html", "markdown", "export"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Tearsheet", page: () => import("./pages/Tearsheet") },
    WEEKLY: { title: "Weekly Report", page: () => import("./pages/WeeklyReport") },
  },
  options: { period: "string" },
  examples: [
    "REPORT",
    "REPORT WEEKLY",
    "REPORT period=1W",
    "REPORT period=YTD",
    "REPORT period=MTD",
    "REPORT period=QTD",
    "TEAR period=ALL",
  ],
  reads: ["portfolios", "positions", "trades", "nav_history", "notes_docs", "market"],
  writes: [],
  minRole: "view",
});
