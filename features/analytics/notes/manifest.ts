import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "NOTES",
  aliases: ["PAD"],
  title: "Notes & working space",
  description:
    "Shared markdown research notebook with folders, tags, multi-ticker chips, pinning, soft-archiving, a unified feed across terminal notes, and an offline local scratchpad.",
  group: "analytics",
  menuCategory: "Research & Workflow",
  keywords: ["notes", "pad", "scratchpad", "markdown", "research", "journal", "ic"],
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Workspace", page: () => import("./pages/Workspace") },
    ALL: { title: "All Terminal Notes", page: () => import("./pages/AllNotes") },
    SCRATCH: { title: "Local Scratchpad", page: () => import("./pages/Scratch") },
  },
  options: { folder: "string", q: "string" },
  examples: [
    "NOTES",
    "NOTES NVDA",
    "NOTES folder=ic",
    "NOTES ALL",
    "NOTES SCRATCH",
  ],
  api: "./api",
  reads: ["users", "thesis_memos", "ern_notes", "macro_notes", "news_pins"],
  writes: ["notes_docs"],
  minRole: "view",
});
