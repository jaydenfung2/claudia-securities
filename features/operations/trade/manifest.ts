import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "TRADE",
  aliases: ["BOOK"],
  title: "Trade blotter",
  description:
    "Records trades in our own book (no broker orders). Every booked, amended or cancelled trade rebuilds positions and writes an audit row.",
  group: "operations",
  owner: "@jaydenfung2",
  ticker: "optional",
  subpages: {
    "": { title: "New trade", page: () => import("./pages/Book") },
    BLOTTER: { title: "Blotter", page: () => import("./pages/Blotter") },
  },
  options: { date: "string" },
  examples: ["TRADE", "TRADE MSFT", "TRADE BLOTTER", "TRADE BLOTTER date=2026-12-10"],
  reads: ["securities", "trades"],
  writes: ["trades", "positions"],
  minRole: "view",
});
