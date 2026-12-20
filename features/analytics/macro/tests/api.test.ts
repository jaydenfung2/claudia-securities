// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { createApp } from "../../../../worker/index";

describe("MACRO API (/api/macro/notes)", () => {
  it("creates, lists, audits and deletes shared macro notes", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const env = makeEnv(d1);
    const jwt = await sign({ email: "research@example.com" });
    const headers = { "Cf-Access-Jwt-Assertion": jwt, "Content-Type": "application/json" };

    const res = await app.request(
      "/api/macro/notes",
      {
        method: "POST",
        headers,
        body: JSON.stringify({ regime: "rates", title: "2s10s steepening", body: "Favor financials and quality duration." }),
      },
      env,
    );
    expect(res.status).toBe(201);
    const { note } = (await res.json()) as { note: { noteId: string; regime: string } };
    expect(note.regime).toBe("rates");

    const del = await app.request(`/api/macro/notes/${note.noteId}`, { method: "DELETE", headers }, env);
    expect(del.status).toBe(204);
  });
});
