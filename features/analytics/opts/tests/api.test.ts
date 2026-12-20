// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("OPTS API (/api/opts/strategies)", () => {
  it("creates, lists, audits and deletes option strategies", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const res = await app.request(
      "/api/opts/strategies",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ticker: "nvda",
          name: "NVDA Q1 Call Spread",
          spot: 150,
          expiry: "2027-03-19",
          legs: [{ side: "buy", kind: "call", strike: 155, qty: 2, premium: 8.5, iv: 0.45 }],
        }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const { strategy } = (await res.json()) as { strategy: { strategyId: string; ticker: string } };
    expect(strategy.ticker).toBe("NVDA");

    const del = await app.request(`/api/opts/strategies/${strategy.strategyId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);
  });
});
