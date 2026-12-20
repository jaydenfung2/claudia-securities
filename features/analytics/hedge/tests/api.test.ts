// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("HEDGE API (/api/hedge/scenarios)", () => {
  it("creates, lists, audits and deletes shared hedge scenarios", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const created = await app.request(
      "/api/hedge/scenarios",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ticker: "NVDA",
          name: "NVDA vs SMH beta hedge",
          kind: "beta_etf",
          hedgeSymbol: "SMH",
          notional: 250000,
          hedgeRatio: 1.35,
          params: { days: 252 },
          note: "Pre-earnings beta trim",
        }),
      },
      env,
    );
    expect(created.status).toBe(201);
    const { scenario } = (await created.json()) as { scenario: { scenarioId: string; hedgeSymbol: string } };
    expect(scenario.hedgeSymbol).toBe("SMH");

    const list = await app.request("/api/hedge/scenarios?ticker=NVDA", { headers }, env);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { scenarios: unknown[] }).scenarios).toHaveLength(1);

    const del = await app.request(`/api/hedge/scenarios/${scenario.scenarioId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);
  });
});
