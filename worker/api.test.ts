// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { Hono } from "hono";
import { SignJWT, generateKeyPair } from "jose";
import { createApp } from "./index";
import { requireRole, authenticate } from "./auth/middleware";
import { errorBody, ApiError } from "./errors";
import type { AppEnv } from "./types";
import { AUD, createFakeD1, createKeys, makeEnv, seedUsers, TEAM } from "./testing";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
});

const call = (
  app: Hono<AppEnv>,
  path: string,
  init: { token?: string; env?: Partial<ReturnType<typeof makeEnv>>; url?: string } = {},
) => {
  const headers = new Headers();
  if (init.token) headers.set("Cf-Access-Jwt-Assertion", init.token);
  return app.fetch(
    new Request(init.url ?? `https://pm.example.com${path}`, { headers }),
    makeEnv(ctx.d1, init.env),
  );
};

describe("Access JWT", () => {
  it("accepts a valid token and returns /api/me", async () => {
    const app = createApp({ jwks: keys.jwks });
    const res = await call(app, "/api/me", { token: await keys.sign() });
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      user: {
        userId: "u_admin",
        email: "Jaydenfung1@Gmail.com",
        username: "jayden",
        initials: "JF",
        role: "admin",
      },
    });
  });

  it("serves /api/health behind login", async () => {
    const app = createApp({ jwks: keys.jwks });
    expect((await call(app, "/api/health")).status).toBe(401);
    const res = await call(app, "/api/health", { token: await keys.sign() });
    expect(await res.json()).toEqual({ ok: true });
  });

  it.each([
    ["wrong audience", () => keys.sign({ aud: "other" })],
    ["wrong issuer", () => keys.sign({ iss: "https://evil.cloudflareaccess.com" })],
    ["expired", () => keys.sign({ exp: Math.floor(Date.now() / 1000) - 60 })],
    [
      "bad signature",
      async () => keys.sign({}, (await generateKeyPair("ES256")).privateKey),
    ],
    [
      "no email claim",
      async () => {
        const { privateKey } = await generateKeyPair("ES256");
        return new SignJWT({}).setProtectedHeader({ alg: "ES256", kid: "k1" })
          .setIssuer(`https://${TEAM}`).setAudience(AUD).setExpirationTime("5m").sign(privateKey);
      },
    ],
  ])("401 for %s", async (_n, make) => {
    const app = createApp({ jwks: keys.jwks });
    const res = await call(app, "/api/me", { token: await make() });
    expect(res.status).toBe(401);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("unauthenticated");
  });

  it("401 when header is missing", async () => {
    const res = await call(createApp({ jwks: keys.jwks }), "/api/me");
    expect(res.status).toBe(401);
  });
});

describe("dev bypass", () => {
  const dev = { AUTH_MODE: "dev", DEV_USER_EMAIL: "jaydenfung1@gmail.com" };
  const app = () => createApp({ jwks: keys.jwks });

  it("works with AUTH_MODE=dev on localhost and 127.0.0.1", async () => {
    for (const url of ["http://localhost:8787/api/me", "http://127.0.0.1:5173/api/me"]) {
      expect((await call(app(), "", { env: dev, url })).status).toBe(200);
    }
  });
  it("refused on a non-local host even with AUTH_MODE=dev", async () => {
    expect((await call(app(), "/api/me", { env: dev })).status).toBe(401);
  });
  it("not enabled by other AUTH_MODE values", async () => {
    for (const mode of ["DEV", "true", "", "prod"]) {
      const res = await call(app(), "", {
        env: { ...dev, AUTH_MODE: mode },
        url: "http://localhost:8787/api/me",
      });
      expect(res.status).toBe(401);
    }
  });
  it("not enabled when AUTH_MODE is unset", async () => {
    const res = await call(app(), "", { url: "http://localhost:8787/api/me" });
    expect(res.status).toBe(401);
  });
});

describe("Access not configured", () => {
  it("503 while wrangler.jsonc still holds placeholders, even with no token", async () => {
    const app = createApp({ jwks: keys.jwks });
    for (const env of [
      { ACCESS_AUD: "REPLACE_ACCESS_APPLICATION_AUD_TAG" },
      { ACCESS_TEAM_DOMAIN: "REPLACE_TEAM.cloudflareaccess.com" },
      { ACCESS_AUD: "" },
    ]) {
      const res = await call(app, "/api/me", { env });
      expect(res.status).toBe(503);
      expect(await res.json()).toEqual(errorBody("unavailable", "Login is not configured yet."));
    }
  });
});

describe("user lookup", () => {
  it("403 when email is not in users", async () => {
    const app = createApp({ jwks: keys.jwks });
    const res = await call(app, "/api/me", { token: await keys.sign({ email: "nobody@example.com" }) });
    expect(res.status).toBe(403);
  });
  it("403 when user is inactive", async () => {
    const app = createApp({ jwks: keys.jwks });
    const res = await call(app, "/api/me", { token: await keys.sign({ email: "off@example.com" }) });
    expect(res.status).toBe(403);
  });
});

describe("requireRole", () => {
  const build = (min: "view" | "research" | "trade" | "pm" | "admin") => {
    const app = new Hono<AppEnv>();
    app.onError((e, c) =>
      e instanceof ApiError ? c.json(errorBody(e.code, e.message), e.status) : c.json({}, 500),
    );
    app.use("*", authenticate({ jwks: keys.jwks }));
    app.get("/x", requireRole(min), (c) => c.json({ ok: true }));
    return app;
  };
  it("allows equal or higher roles", async () => {
    const res = await call(build("view"), "/x", { token: await keys.sign({ email: "view@example.com" }) });
    expect(res.status).toBe(200);
    expect((await call(build("research"), "/x", { token: await keys.sign({ email: "research@example.com" }) })).status).toBe(200);
    expect((await call(build("pm"), "/x", { token: await keys.sign({ email: "pm@example.com" }) })).status).toBe(200);
    expect((await call(build("trade"), "/x", { token: await keys.sign() })).status).toBe(200);
  });
  it("403 with the role message when too low", async () => {
    const res = await call(build("research"), "/x", { token: await keys.sign({ email: "view@example.com" }) });
    expect(res.status).toBe(403);
    expect(await res.json()).toEqual({
      error: { code: "forbidden", message: "Your role cannot do this. Needs research." },
    });
    const res2 = await call(build("trade"), "/x", { token: await keys.sign({ email: "research@example.com" }) });
    expect(res2.status).toBe(403);
    expect(await res2.json()).toEqual({
      error: { code: "forbidden", message: "Your role cannot do this. Needs trade." },
    });
  });
  it("blocks view from mutating shared research APIs while allowing GET reads", async () => {
    const app = createApp({ jwks: keys.jwks });
    const viewToken = await keys.sign({ email: "view@example.com" });
    const researchToken = await keys.sign({ email: "research@example.com" });

    expect((await call(app, "/api/macro/notes", { token: viewToken })).status).toBe(200);

    const viewWrite = await app.fetch(
      new Request("https://pm.example.com/api/macro/notes", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": viewToken, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Blocked", body: "No write for view" }),
      }),
      makeEnv(ctx.d1),
    );
    expect(viewWrite.status).toBe(403);
    expect(await viewWrite.json()).toEqual({
      error: { code: "forbidden", message: "Your role cannot do this. Needs research." },
    });

    const researchWrite = await app.fetch(
      new Request("https://pm.example.com/api/macro/notes", {
        method: "POST",
        headers: { "Cf-Access-Jwt-Assertion": researchToken, "Content-Type": "application/json" },
        body: JSON.stringify({ title: "Allowed", body: "Research can write" }),
      }),
      makeEnv(ctx.d1),
    );
    expect(researchWrite.status).toBe(201);
  });
});

describe("errors", () => {
  it("unknown /api route -> 404 JSON", async () => {
    const app = createApp({ jwks: keys.jwks });
    const res = await call(app, "/api/nope", { token: await keys.sign() });
    expect(res.status).toBe(404);
    expect(((await res.json()) as { error: { code: string } }).error.code).toBe("not_found");
  });
  it("unexpected errors -> 500 without stack", async () => {
    const app = createApp({ jwks: keys.jwks });
    const res = await app.fetch(
      new Request("https://pm.example.com/api/me", {
        headers: { "Cf-Access-Jwt-Assertion": await keys.sign() },
      }),
      { ...makeEnv(ctx.d1), DB: undefined as never },
    );
    expect(res.status).toBe(500);
    expect(await res.json()).toEqual({ error: { code: "internal", message: "Something went wrong." } });
  });
});
