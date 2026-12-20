import { defineFeature } from "@shared/feature/defineFeature";

export default defineFeature({
  command: "USERS",
  aliases: [],
  title: "Users",
  description:
    "Admin only. Lists the people who can sign in, adds people, changes their role and deactivates or reactivates them. Every change writes an audit row.",
  group: "operations",
  menuCategory: "Operations",
  owner: "@jaydenfung2",
  ticker: "none",
  subpages: {
    "": { title: "Users", page: () => import("./pages/Users") },
  },
  options: {},
  examples: ["USERS"],
  reads: ["users"],
  writes: ["users"],
  minRole: "admin",
});
