import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "CAL",
  aliases: ["SCHED"],
  title: "Event calendar",
  description:
    "Unified event calendar merging global macro releases, portfolio and watchlist earnings, dividends, corporate actions, thesis catalysts, linked Polymarket events, and team custom events.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Calendar", page: () => import("./pages/Calendar") },
    AGENDA: { title: "Agenda", page: () => import("./pages/Agenda") },
    CUSTOM: { title: "Custom", page: () => import("./pages/CustomEvents") },
  },
  options: { scope: "string", cat: "string", days: "string", month: "string" },
  examples: ["CAL", "CAL NVDA", "CAL scope=portfolio", "CAL AGENDA days=30", "CAL CUSTOM"],
  api: "./api",
  reads: ["securities", "positions", "portfolio"],
  writes: ["cal_events"],
  minRole: "view",
});
