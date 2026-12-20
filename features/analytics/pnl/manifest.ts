import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "PNL",
  aliases: ["PL"],
  title: "P&L Decomposition",
  description:
    "Windowed portfolio P&L decomposition (1D, 1W, WTD, 1M, MTD, QTD, YTD, 1Y) separating local asset return, FX translation, and cross-term interaction in GBP with exact GBX scaling, long/short split, realised vs unrealised summary, and sector attribution.",
  group: "analytics",
  menuCategory: "Portfolio",
  menuOrder: 15,
  keywords: ["pnl", "p&l", "profit", "loss", "fx", "sector", "contributors", "detractors", "realised", "unrealised"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Summary", page: () => import("./pages/Summary") },
    FX: { title: "FX Breakdown", page: () => import("./pages/FxBreakdown") },
    SECTOR: { title: "Sector", page: () => import("./pages/SectorBreakdown") },
  },
  options: {
    window: "string",
  },
  examples: [
    "PNL",
    "PL window=MTD",
    "PNL YTD",
    "PNL FX window=QTD",
    "PNL SECTOR window=1D",
    "PNL NVDA",
  ],
  reads: ["portfolios", "positions", "trades", "market"],
  writes: [],
  minRole: "view",
});
