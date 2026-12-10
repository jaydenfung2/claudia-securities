import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "SEC",
  aliases: [],
  title: "Securities master",
  description:
    "Finds any ticker and shows its page. SEC <ticker> opens DES (description, quote, our position), GP draws the price graph with our trades, and PRICE lists daily closes. Admins add anything not in the directory (for example London stocks) with SEC ADD. Traders type in closing prices for London stocks on PRICE.",
  group: "reference",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "Overview", page: () => import("./pages/List") },
    DES: { title: "Description", page: () => import("./pages/Des") },
    GP: { title: "Graph", page: () => import("./pages/Graph") },
    PRICE: { title: "Prices", page: () => import("./pages/Price") },
    ADD: { title: "Add by hand", page: () => import("./pages/Add") },
    EDIT: { title: "Edit", page: () => import("./pages/Edit") },
  },
  options: { range: "string", bar: "string", ccy: "string", vs: "string", ma: "string", days: "string", period: "string" },
  examples: [
    "SEC",
    "SEC NVDA",
    "SEC NVDA DES",
    "SEC NVDA GP range=5Y bar=1W",
    "SEC NVDA GP vs=SPY",
    "SEC NVDA GP ccy=GBP",
    "SEC VOD PRICE",
    "SEC NVDA PRICE period=M",
    "SEC ADD",
    "SEC VOD EDIT",
  ],
  reads: ["securities", "market"],
  writes: ["securities", "market"],
  minRole: "view",
});
