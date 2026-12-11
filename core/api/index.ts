import type { Hono } from "hono";
import type { AppEnv } from "../../worker/types";
import { directoryApp } from "./directory";
import { fundamentalsApp } from "./fundamentals";
import { listingsApp } from "./listings";
import { marketApp } from "./market";
import { portfolioApp } from "./portfolio";
import { securitiesApp } from "./securities";
import { usersApp } from "./users";

/** Core (non-feature) API modules, mounted by worker/index.ts under /api. Always behind authenticate. */
export const coreMounts: { path: string; app: Hono<AppEnv> }[] = [
  { path: "/securities", app: securitiesApp },
  { path: "/portfolio", app: portfolioApp },
  { path: "/market", app: marketApp },
  { path: "/listings", app: listingsApp },
  { path: "/directory", app: directoryApp },
  { path: "/users", app: usersApp },
  { path: "/fundamentals", app: fundamentalsApp },
];
