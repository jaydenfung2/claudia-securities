import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "CORR",
  aliases: ["PCA"],
  title: "Correlation structure & PCA",
  description:
    "Hierarchically clustered cross-asset correlation heatmap, 30D vs 252D correlation spike / diversification breakdown detector, and PCA eigendecomposition with Effective Number of Independent Bets.",
  group: "analytics",
  menuCategory: "Risk & Hedging",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Matrix", page: () => import("./pages/Matrix") },
    BREAK: { title: "Breakdown", page: () => import("./pages/Breakdown") },
    PCA: { title: "PCA", page: () => import("./pages/Pca") },
  },
  options: { window: "string" },
  examples: ["CORR", "CORR window=60", "CORR BREAK", "CORR PCA", "PCA"],
  reads: ["portfolios", "positions", "market"],
  writes: [],
  minRole: "view",
});
