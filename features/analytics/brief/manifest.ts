import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "BRIEF",
  aliases: ["DESK"],
  title: "Morning Brief",
  description:
    "One-page pre-market desk digest aggregating overnight movers across portfolio holdings and watchlists, GBP FX moves, today's calendar events, unacknowledged alerts, pending trade sign-off proposals, and recent SEC filings.",
  group: "analytics",
  menuCategory: "Portfolio & Execution",
  menuOrder: 5,
  keywords: ["brief", "desk", "morning", "digest", "pre-market", "summary", "movers", "filings", "alerts"],
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Morning Brief", page: () => import("./pages/MorningBrief") },
  },
  options: {},
  examples: ["BRIEF", "DESK"],
  reads: ["portfolios", "positions", "trades", "market", "alert_events", "cal_events", "mon_lists"],
  writes: [],
  minRole: "view",
});
