import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "IC",
  aliases: [],
  title: "Investment committee",
  description:
    "Review fund exposures, separated actual and historical limit compliance, factor exposures, and PM escalations. Download a one-page PDF and resolve or cancel escalations.",
  group: "analytics",
  menuCategory: "Portfolio",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Overview", page: () => import("./pages/Committee") },
    OVERVIEW: { title: "Overview", page: () => import("./pages/Committee") },
    LIMIT: { title: "Limits", page: () => import("./pages/Limit") },
    FACTORS: { title: "Factors", page: () => import("./pages/Factors") },
    OPEN: { title: "Open", page: () => import("./pages/Open") },
    HISTORY: { title: "History", page: () => import("./pages/History") },
  },
  options: {},
  examples: ["IC", "IC OVERVIEW", "IC LIMIT", "IC FACTORS", "IC OPEN", "IC HISTORY"],
  reads: ["portfolios", "positions", "trades", "market", "risk_limits", "meet_items"],
  writes: ["meet_items"],
  minRole: "view",
});
