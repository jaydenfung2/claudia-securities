import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "POLY",
  aliases: ["PRED"],
  title: "Polymarket research",
  description:
    "Searches live Polymarket prediction markets, charts historical implied probabilities, and links catalyst or event-hedge markets to tickers and the book.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Markets", page: () => import("./pages/Markets") },
    WATCH: { title: "Linked", page: () => import("./pages/Watch") },
    EVENT: { title: "Event", page: () => import("./pages/Event") },
  },
  options: { q: "string", slug: "string", tag: "string", range: "string" },
  examples: ["POLY", "POLY NVDA", "POLY q=fed", "POLY WATCH", "POLY EVENT slug=fed-decision-in-december"],
  api: "./api",
  reads: ["securities"],
  writes: ["poly_links"],
  minRole: "view",
});
