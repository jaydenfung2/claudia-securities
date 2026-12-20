import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "COMP",
  aliases: ["PEERS"],
  title: "Peer comps",
  description:
    "Side-by-side equity comparable valuation multiples, margins, growth, mean/median benchmarks and shared peer groups from SEC EDGAR financials and live quotes.",
  group: "analytics",
  menuCategory: "Research",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Table", page: () => import("./pages/Table") },
    CHART: { title: "Valuation Chart", page: () => import("./pages/Chart") },
    GROUPS: { title: "Peer Groups", page: () => import("./pages/Groups") },
  },
  options: { peers: "string", group: "string", preset: "string", axis: "string" },
  examples: ["COMP", "COMP NVDA peers=AMD,AVGO,QCOM,INTC", "COMP CHART", "COMP GROUPS"],
  api: "./api",
  reads: ["securities", "market"],
  writes: ["comp_groups"],
  minRole: "view",
});
