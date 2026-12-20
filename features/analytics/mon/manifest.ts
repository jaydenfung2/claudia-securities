import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "MON",
  aliases: ["WATCH"],
  title: "Market monitor & watchlists",
  description:
    "Live multi-horizon watchlists with sparklines, 52-week range distance, proportional treemap heatmaps, and movers boards from quotes and daily history.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Lists", page: () => import("./pages/Lists") },
    MAP: { title: "Heatmap", page: () => import("./pages/Heatmap") },
    MOVER: { title: "Movers", page: () => import("./pages/Movers") },
  },
  options: { list: "string", size: "string" },
  examples: ["MON", "MON MAP", "MON MOVER", "MON list=Core"],
  api: "./api",
  reads: ["securities", "positions", "market"],
  writes: ["mon_lists"],
  minRole: "view",
});
