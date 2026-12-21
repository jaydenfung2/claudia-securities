// @vitest-environment node
import { Hono } from "hono";
import { expect, it } from "vitest";
import { authenticate } from "../../../../worker/auth/middleware";
import { ApiError, errorBody } from "../../../../worker/errors";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import type { AppEnv } from "../../../../worker/types";
import { meetApp } from "../api";
import type { MeetingItem } from "../types";

it("accepts trade suggestions and reserves audited outcomes and escalations for PMs", async () => {
  const { d1, raw } = createFakeD1();
  seedUsers(raw);
  raw.exec(`INSERT INTO users (user_id, email, username, initials, role, active)
    VALUES ('u_meet', 'agenda@example.com', 'agenda', 'AG', 'trade', 1)`);
  const { jwks, sign } = await createKeys();
  const app = new Hono<AppEnv>();
  app.use("*", authenticate({ jwks }));
  app.route("/api/meet", meetApp);
  app.onError((err, c) => {
    if (err instanceof ApiError) return c.json(errorBody(err.code, err.message), err.status);
    throw err;
  });
  const env = makeEnv(d1);
  async function request(user: string, data?: unknown, id?: string) {
    return app.request("/api/meet" + (id ? "/" + id : ""), {
      method: id && id !== "archive" ? "PATCH" : data ? "POST" : "GET",
      headers: { "Cf-Access-Jwt-Assertion": await sign({ email: user === "admin" ? "jaydenfung1@gmail.com" : user + "@example.com" }) },
      body: JSON.stringify(data),
    }, env);
  }
  const draft = { date: "2026-12-22", symbol: "nvda", title: "Discuss mandate" };
  expect((await request("research", draft)).status).toBe(403);
  expect((await request("agenda", { ...draft, date: "2026-02-30" })).status).toBe(400);
  expect((await request("agenda", { ...draft, createdBy: "PM" })).status).toBe(400);
  const response = await request("agenda", draft);
  expect(response.status).toBe(201);
  const { item } = await response.json() as { item: MeetingItem };
  expect(item).toMatchObject({ status: "suggested", symbol: "NVDA", createdBy: "AG", version: 1 });
  const vote = { version: 1, status: "escalated", decision: "Review concentration limit" };
  expect((await request("agenda", vote, item.id)).status).toBe(403);
  expect((await request("pm", vote, item.id)).status).toBe(200);
  expect((await request("pm", vote, item.id)).status).toBe(409);
  expect((await request("pm", { ...vote, version: 2 }, item.id)).status).toBe(409);
  expect(await (await request("view")).json()).toMatchObject({
    items: [{ ...vote, version: 2, decidedBy: "PM" }],
  });
  expect(raw.prepare("SELECT action FROM audit_log WHERE feature='meet' ORDER BY audit_id").all())
    .toEqual([{ action: "suggest" }, { action: "decide" }]);
  const detail = { ...draft, version: 2, title: "New title" };
  expect((await request("agenda", detail, item.id + "/details")).status).toBe(403);
  expect((await request("pm", detail, item.id + "/details")).status).toBe(200);
  const close = { version: 3, result: "resolved", note: "Limit confirmed" };
  expect((await request("agenda", close, item.id + "/close")).status).toBe(403);
  expect((await request("pm", close, item.id + "/close")).status).toBe(200);
  expect((await request("pm", close, item.id + "/close")).status).toBe(409);
  expect(await (await request("view")).json()).toMatchObject({ items: [
    { title: detail.title, decision: vote.decision, icResult: "resolved", icNote: close.note, version: 4 },
  ] });
  const archive = { date: draft.date, scope: "agenda", items: [{ id: item.id, version: 4 }] };
  const next = (await (await request("agenda", draft)).json() as { item: MeetingItem }).item;
  expect((await request("agenda", { ...detail, version: 1 }, next.id + "/details")).status).toBe(200);
  expect((await request("pm", archive, "archive")).status).toBe(403);
  expect((await request("admin", archive, "archive")).status).toBe(409);
  archive.items.push({ id: next.id, version: 1 });
  expect((await request("admin", archive, "archive")).status).toBe(409);
  archive.items[1]!.version = 2;
  expect((await request("admin", archive, "archive")).status).toBe(200);
  expect(await (await request("view")).json()).toEqual({ items: [] });
  expect(raw.prepare("SELECT count(*) n FROM meet_items WHERE archived_at IS NOT NULL").get()?.n).toBe(2);
  expect(raw.prepare("SELECT count(*) n FROM audit_log WHERE action='archive_agenda'").get()?.n).toBe(1);
});
