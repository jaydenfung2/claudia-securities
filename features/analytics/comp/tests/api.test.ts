// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("COMP API (/api/comp/groups)", () => {
  it("creates, updates with version check, rejects duplicates and deletes groups", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const res = await app.request(
      "/api/comp/groups",
      { method: "POST", headers, body: JSON.stringify({ name: "AI Semis", symbols: ["nvda", "amd", "NVDA"] }) },
      env,
    );
    expect(res.status).toBe(201);
    const { group } = (await res.json()) as { group: { groupId: string; symbols: string[]; version: number } };
    expect(group.symbols).toEqual(["NVDA", "AMD"]);

    const dup = await app.request(
      "/api/comp/groups",
      { method: "POST", headers, body: JSON.stringify({ name: "ai semis", symbols: ["AVGO"] }) },
      env,
    );
    expect(dup.status).toBe(409);

    const patch = await app.request(
      `/api/comp/groups/${group.groupId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, symbols: ["NVDA", "AMD", "AVGO"] }) },
      env,
    );
    expect(patch.status).toBe(200);

    const del = await app.request(`/api/comp/groups/${group.groupId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);
  });
});
