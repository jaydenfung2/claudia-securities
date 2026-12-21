import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "MEET",
  aliases: ["AGENDA"],
  title: "Weekly PM meeting",
  description: "Browse the meeting calendar, suggest and edit agenda items, review outcomes and refer strategic questions to the investment committee. Decisions do not execute trades.",
  group: "analytics",
  menuCategory: "Portfolio",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: { "": { title: "Agenda", page: () => import("./pages/Agenda") } },
  options: { date: "string" },
  examples: ["MEET", "MEET NVDA", "MEET date=2026-12-21"],
  api: "./api",
  reads: ["meet_items"],
  writes: ["meet_items"],
  minRole: "view",
});
