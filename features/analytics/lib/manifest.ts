import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "LIB",
  aliases: [],
  title: "Research library",
  description: "Share OneDrive and SharePoint links to files and folders across the team. Open LIB with a ticker to filter by company.",
  group: "analytics",
  menuCategory: "Research",
  keywords: ["library", "files", "links", "OneDrive", "SharePoint", "model", "report"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: { "": { title: "Research library", page: () => import("./pages/Library") } },
  options: {},
  examples: ["LIB", "LIB NVDA"],
  api: "./api",
  reads: ["lib_links"],
  writes: ["lib_links"],
  minRole: "view",
});
