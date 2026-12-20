import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "IDEA",
  aliases: ["PIPE"],
  title: "Idea pipeline",
  description:
    "Investment idea funnel from sourcing through IC approval, with quick stage progression, conviction ratings, cross-feature research drill-downs, and a passed-idea shadow performance tracker.",
  group: "analytics",
  menuCategory: "Research & Workflow",
  keywords: ["idea", "pipeline", "pipe", "funnel", "sourcing", "shadow", "passed", "conviction"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Pipeline", page: () => import("./pages/Pipeline") },
    SHADOW: { title: "Shadow Tracker", page: () => import("./pages/Shadow") },
  },
  options: { stage: "string", dir: "string" },
  examples: [
    "IDEA",
    "IDEA NVDA",
    "IDEA stage=deep_dive",
    "IDEA dir=short",
    "IDEA SHADOW",
  ],
  api: "./api",
  reads: ["idea_items", "market"],
  writes: ["idea_items"],
  minRole: "view",
});
