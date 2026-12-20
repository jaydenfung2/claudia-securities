import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "ERN",
  aliases: ["EARN"],
  title: "Earnings & forensics",
  description:
    "Earnings surprise history, post-earnings drift, daily earnings calendar, accounting quality scorecards (Piotroski, Altman Z, Beneish M), and shared quarter research notes.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "History", page: () => import("./pages/History") },
    CAL: { title: "Calendar", page: () => import("./pages/Calendar") },
    QUAL: { title: "Quality", page: () => import("./pages/Quality") },
  },
  options: { date: "string", period: "string" },
  examples: ["ERN", "ERN NVDA", "ERN CAL", "ERN NVDA QUAL"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["ern_notes"],
  minRole: "view",
});
