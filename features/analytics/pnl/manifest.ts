import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "PNL",
  aliases: ["PL"],
  title: "P&L Decomposition",
  description:
    "Windowed portfolio P&L decomposition (1D, 1W, WTD, 1M, MTD, QTD, YTD, 1Y, SI / Since Inception) separating local asset return, FX translation, and cross-term interaction in GBP with exact GBX scaling, long/short split, realised vs unrealised summary, and sector attribution.",
  group: "analytics",
  menuCategory: "Portfolio",
  menuOrder: 15,
  keywords: ["pnl", "p&l", "profit", "loss", "factor", "alpha", "sharpe", "fx", "sector", "inception", "si", "contributors", "detractors", "realised", "unrealised"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Summary", page: () => import("./pages/Summary") },
    FACTOR: { title: "Factor P&L", page: () => import("./pages/FactorPnl") },
    FX: { title: "FX Breakdown", page: () => import("./pages/FxBreakdown") },
    SECTOR: { title: "Sector", page: () => import("./pages/SectorBreakdown") },
  },
  options: {
    window: "string",
    from: "string",
    to: "string",
  },
  examples: [
    "PNL",
    "PNL window=SI",
    "PNL window=CUSTOM from=2026-10-01 to=2026-11-30",
    "PNL FACTOR",
    "PNL FACTOR window=1M",
    "PNL FACTOR window=SI",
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
