// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("POLY API (/api/poly/links)", () => {
  it("creates, lists, updates with optimistic locking, audits and deletes links", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const created = await app.request(
      "/api/poly/links",
      {
        method: "POST",
        headers,
        body: JSON.stringify({
          ticker: "nvda",
          eventSlug: "us-china-chip-export",
          eventTitle: "US tightens AI chip export curbs?",
          question: "New curbs before Q2?",
          role: "hedge",
          direction: "yes",
          note: "Tail hedge for NVDA long",
        }),
      },
      env,
    );
    expect(created.status).toBe(201);
    const { link } = (await created.json()) as { link: { linkId: string; ticker: string; version: number } };
    expect(link.ticker).toBe("NVDA");
    expect(link.version).toBe(1);

    const list = await app.request("/api/poly/links?ticker=NVDA", { headers }, env);
    expect(list.status).toBe(200);
    expect(((await list.json()) as { links: unknown[] }).links).toHaveLength(1);

    const okPatch = await app.request(
      `/api/poly/links/${link.linkId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, direction: "no", note: "Updated" }) },
      env,
    );
    expect(okPatch.status).toBe(200);
    const stale = await app.request(
      `/api/poly/links/${link.linkId}`,
      { method: "PATCH", headers, body: JSON.stringify({ version: 1, direction: "watch" }) },
      env,
    );
    expect(stale.status).toBe(409);

    const del = await app.request(`/api/poly/links/${link.linkId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);

    const audits = raw.prepare("SELECT action FROM audit_log WHERE table_name = 'poly_links' ORDER BY audit_id").all() as { action: string }[];
    expect(audits.map((a) => a.action)).toEqual(["create", "update", "delete"]);
  });
});
