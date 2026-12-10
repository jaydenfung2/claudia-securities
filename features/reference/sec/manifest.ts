import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "SEC",
  aliases: [],
  title: "Securities master",
  description:
    "Lists and maintains the securities table, so every ticker in the terminal has one internal ID. Admins add a security here before its first trade.",
  group: "reference",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "List", page: () => import("./pages/List") },
    NEW: { title: "New", page: () => import("./pages/New") },
    EDIT: { title: "Edit", page: () => import("./pages/Edit") },
  },
  options: {},
  examples: ["SEC", "SEC VOD", "SEC NEW", "SEC VOD EDIT"],
  reads: ["securities"],
  writes: ["securities"],
  minRole: "view",
});
