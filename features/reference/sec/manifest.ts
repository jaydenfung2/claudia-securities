import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "SEC",
  aliases: [],
  title: "Securities master",
  description:
    "Lists and maintains the securities table, so every ticker in the terminal has one internal ID. US tickers are added from the directory when first traded. Admins add anything else (for example London stocks) by hand with SEC ADD. Traders type in closing prices for London stocks with SEC <SYMBOL> PRICE.",
  group: "reference",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "List", page: () => import("./pages/List") },
    ADD: { title: "Add by hand", page: () => import("./pages/Add") },
    EDIT: { title: "Edit", page: () => import("./pages/Edit") },
    PRICE: { title: "Price", page: () => import("./pages/Price") },
  },
  options: {},
  examples: ["SEC", "SEC VOD", "SEC ADD", "SEC VOD EDIT", "SEC VOD PRICE"],
  reads: ["securities", "market"],
  writes: ["securities", "market"],
  minRole: "view",
});
