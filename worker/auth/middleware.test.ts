// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "../index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../testing";
import { clearUserCache } from "./middleware";

let keys: Awaited<ReturnType<typeof createKeys>>;
let ctx: ReturnType<typeof createFakeD1>;
let userQueries: number;

beforeEach(async () => {
  keys = await createKeys();
  ctx = createFakeD1();
  seedUsers(ctx.raw);
  userQueries = 0;
  const prepare = ctx.d1.prepare.bind(ctx.d1);
  ctx.d1.prepare = (sql: string) => {
    if (/FROM users WHERE email/.test(sql)) userQueries++;
    return prepare(sql);
  };
});

async function me(email: string) {
  const res = await createApp({ jwks: keys.jwks }).fetch(
    new Request("https://pm.example.com/api/me", { headers: { "Cf-Access-Jwt-Assertion": await keys.sign({ email }) } }),
    makeEnv(ctx.d1),
  );
  return res.status;
}

describe("user row cache", () => {
  it("skips the users query on a second request and ignores email case", async () => {
    expect(await me("view@example.com")).toBe(200);
    expect(await me("View@Example.com")).toBe(200);
    expect(userQueries).toBe(1);
  });

  it("rejects a user deactivated after the cache was cleared", async () => {
    expect(await me("view@example.com")).toBe(200);
    ctx.raw.exec("UPDATE users SET active = 0 WHERE user_id = 'u_view'");
    clearUserCache("view@example.com");
    expect(await me("view@example.com")).toBe(403);
    expect(userQueries).toBe(2);
  });

  it("still rejects inactive and unknown users", async () => {
    expect(await me("off@example.com")).toBe(403);
    expect(await me("off@example.com")).toBe(403);
    expect(await me("nobody@example.com")).toBe(403);
  });

  it("is cleared by the users PATCH route", async () => {
    expect(await me("view@example.com")).toBe(200);
    const res = await createApp({ jwks: keys.jwks }).fetch(
      new Request("https://pm.example.com/api/users/u_view", {
        method: "PATCH",
        headers: { "Cf-Access-Jwt-Assertion": await keys.sign(), "Content-Type": "application/json" },
        body: JSON.stringify({ version: 1, active: false }),
      }),
      makeEnv(ctx.d1),
    );
    expect(res.status).toBe(200);
    expect(await me("view@example.com")).toBe(403);
  });

  it("clearUserCache() with no argument clears everyone", async () => {
    await me("view@example.com");
    clearUserCache();
    await me("view@example.com");
    expect(userQueries).toBe(2);
  });
});
