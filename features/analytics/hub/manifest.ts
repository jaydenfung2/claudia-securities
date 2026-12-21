import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "HUB",
  aliases: [],
  title: "Company workspace",
  description: "Open the latest thesis, OneDrive research, catalysts and PM discussions for one company.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "required",
  subpages: { "": { title: "Company workspace", page: () => import("./pages/Workspace") } },
  options: {},
  examples: ["HUB NVDA"],
  reads: ["thesis_memos", "thesis_catalysts", "lib_links", "meet_items"],
  writes: [],
  minRole: "view",
});
