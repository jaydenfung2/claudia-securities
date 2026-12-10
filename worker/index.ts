import { Hono } from "hono";
import type { JWTVerifyGetKey } from "jose";
import { coreMounts } from "../core/api";
import { BUILD_ID } from "../shared/build/buildId";
import { desktop } from "./desktop";
import { authenticate } from "./auth/middleware";
import { ApiError, errorBody } from "./errors";
import type { AppEnv } from "./types";

/**
 * Feature api modules (mounted later from feature manifests). No features
 * exist yet; do not build the mounting mechanism before then.
 * Each entry will be { path: string; app: Hono<AppEnv> } mounted under /api.
 */
const featureMounts: { path: string; app: Hono<AppEnv> }[] = [];

export interface AppDeps {
  /** Test injection for Access signing keys (no network). */
  jwks?: JWTVerifyGetKey;
}

export function createApp(deps: AppDeps = {}) {
  const app = new Hono<AppEnv>();
  const api = new Hono<AppEnv>();

  api.use("*", async (c, next) => {
    c.set("requestId", c.req.header("Cf-Ray") ?? crypto.randomUUID());
    await next();
  });
  api.use("*", authenticate({ jwks: deps.jwks }));

  api.get("/health", (c) => c.json({ ok: true }));
  api.get("/meta", (c) => c.json({ buildId: BUILD_ID, minAppVersion: c.env.MIN_APP_VERSION ?? "0.0.0" }));
  api.get("/me", (c) => c.json({ user: c.var.user }));

  for (const m of coreMounts) api.route(m.path, m.app);

  // --- Feature api modules are mounted here (see featureMounts above). ---
  for (const m of featureMounts) api.route(m.path, m.app);

  app.route("/api", api);
  app.route("/desktop", desktop);

  app.notFound((c) => c.json(errorBody("not_found", "Not found."), 404));
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    console.error("Unhandled error", c.var.requestId, err);
    return c.json(errorBody("internal", "Something went wrong."), 500);
  });
  return app;
}

const app = createApp();
export default app;
