import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "VALS",
  aliases: [],
  title: "Internal valuations",
  description: "Latest thesis targets, conviction and price gaps by ticker. Open DIFF to compare memos.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Internal valuations", page: () => import("./pages/Valuations") },
  },
  options: {},
  examples: ["VALS", "VALS NVDA"],
  reads: ["thesis_memos", "market"],
  writes: [],
  minRole: "view",
});
