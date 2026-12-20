import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "THESIS",
  aliases: ["MEMO"],
  title: "Thesis & catalysts",
  description:
    "Structured per-ticker investment memos (stance, conviction, target price, bull/base/bear cases, variant perception, risks, kill criteria) with live snapshot diffs, dated catalyst tracking, and a fund-wide IC log.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Thesis", page: () => import("./pages/Memo") },
    CAT: { title: "Catalysts", page: () => import("./pages/Catalysts") },
    IC: { title: "IC Log", page: () => import("./pages/IcLog") },
  },
  options: { stance: "string", status: "string" },
  examples: ["THESIS", "THESIS NVDA", "THESIS CAT", "THESIS IC stance=long"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["thesis_memos", "thesis_catalysts"],
  minRole: "view",
});
