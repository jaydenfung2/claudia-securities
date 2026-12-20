import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "NEWS",
  aliases: ["FEED"],
  title: "News & SEC events",
  description:
    "Live equity and market headlines, SEC Form 4 insider and 13D/13G ownership filings, SEC 8-K material corporate events, and shared team pinned research notes.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Headlines", page: () => import("./pages/Headlines") },
    INSIDER: { title: "Insiders (Form 4)", page: () => import("./pages/Insider") },
    EVENTS: { title: "8-K Events", page: () => import("./pages/Events") },
  },
  options: { q: "string" },
  examples: ["NEWS", "NEWS NVDA", "NEWS q=semiconductors", "NEWS NVDA INSIDER", "NEWS NVDA EVENTS"],
  api: "./api",
  reads: ["securities"],
  writes: ["news_pins"],
  minRole: "view",
});
