import type { Hono } from "hono";
import type { AppEnv } from "../../worker/types";
import { auditApp } from "./audit";
import { bookmarksApp } from "./bookmarks";
import { corpApp } from "./corp";
import { layoutsApp } from "./layouts";
import { portfolioApp } from "./portfolio";
import { pricesApp } from "./prices";
import { securitiesApp } from "./securities";
import { syncApp } from "./sync";
import { usersApp } from "./users";

/** Core (non-feature) API modules, mounted by worker/index.ts under /api. Always behind authenticate. */
export const coreMounts: { path: string; app: Hono<AppEnv> }[] = [
  { path: "/securities", app: securitiesApp },
  { path: "/portfolio", app: portfolioApp },
  { path: "/corp", app: corpApp },
  { path: "/market/prices", app: pricesApp },
  { path: "/layouts", app: layoutsApp },
  { path: "/users", app: usersApp },
  { path: "/sync", app: syncApp },
  { path: "/audit", app: auditApp },
  { path: "/bookmarks", app: bookmarksApp },
];
