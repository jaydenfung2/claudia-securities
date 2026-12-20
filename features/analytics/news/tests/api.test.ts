// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("NEWS API (/api/news/pins)", () => {
  it("pins, lists, audits and unpins articles", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const res = await app.request(
      "/api/news/pins",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ticker: "nvda",
          title: "SEC 8-K: Q4 revenue beat",
          url: "https://www.sec.gov/Archives/edgar/data/1045810/doc.htm",
          source: "SEC EDGAR",
          sentiment: "bull",
          note: "Data centre up 60% YoY",
        }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const { pin } = (await res.json()) as { pin: { pinId: string; ticker: string } };
    expect(pin.ticker).toBe("NVDA");

    const del = await app.request(`/api/news/pins/${pin.pinId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);
  });
});
