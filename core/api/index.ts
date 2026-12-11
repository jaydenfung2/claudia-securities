import type { Hono } from "hono";
import type { AppEnv } from "../../worker/types";
import { directoryApp } from "./directory";
import { layoutsApp } from "./layouts";
import { marketApp } from "./market";
import { portfolioApp } from "./portfolio";
import { securitiesApp } from "./securities";

/** Core (non-feature) API modules, mounted by worker/index.ts under /api. Always behind authenticate. */
export const coreMounts: { path: string; app: Hono<AppEnv> }[] = [
  { path: "/securities", app: securitiesApp },
  { path: "/portfolio", app: portfolioApp },
  { path: "/market", app: marketApp },
  { path: "/directory", app: directoryApp },
  { path: "/layouts", app: layoutsApp },
];
