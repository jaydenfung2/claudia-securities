import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "OWN",
  aliases: ["HOLD"],
  title: "Ownership & capital allocation",
  description:
    "Institutional holder concentration, activist 13D/13G tags, smart-money watch lists, short interest trends, and multi-year capital allocation analysis.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Institutions", page: () => import("./pages/Inst") },
    SHORT: { title: "Short Interest", page: () => import("./pages/ShortInterest") },
    CAP: { title: "Capital Allocation", page: () => import("./pages/CapAlloc") },
  },
  options: { limit: "string" },
  examples: ["OWN", "OWN NVDA", "OWN NVDA SHORT", "OWN NVDA CAP"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["own_watches"],
  minRole: "view",
});
