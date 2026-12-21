import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "IC",
  aliases: [],
  title: "Investment committee",
  description: "Review fund exposures, active risk limits and PM escalations. Download a one-page PDF and close or cancel escalations.",
  group: "analytics",
  menuCategory: "Portfolio",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Committee report", page: () => import("./pages/Committee") },
  },
  options: {},
  examples: ["IC"],
  reads: ["portfolios", "positions", "trades", "market", "risk_limits", "meet_items"],
  writes: ["meet_items"],
  minRole: "view",
});
