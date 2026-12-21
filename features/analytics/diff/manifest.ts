import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "DIFF",
  aliases: [],
  title: "Thesis comparison",
  description: "Compare two saved thesis memos for one company and track price movement since a snapshot.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Thesis comparison", page: () => import("./pages/Compare") },
  },
  options: {},
  examples: ["DIFF", "DIFF NVDA"],
  reads: ["thesis_memos", "market"],
  writes: [],
  minRole: "view",
});
