// @vitest-environment node
import { describe, expect, it } from "vitest";
import { createApp } from "../../../../worker/index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "../../../../worker/testing";
import { isDriveLink, type LibraryLink } from "../types";

describe("LIB", () => {
  it("accepts OneDrive links and rejects other destinations", () => {
    for (const url of ["https://1drv.ms/x/s!xxx", "https://onedrive.live.com/?id=1", "https://fund-my.sharepoint.com/:x:/g/personal/a?e=1"]) {
      expect(isDriveLink(url)).toBe(true);
    }
    for (const url of ["file:///local", "http://1drv.ms/x", "https://sharepoint.com.example.org/doc",
      "https://other.example@fund.sharepoint.com/x", "https://1drv.ms:3000/x", "https://1drv.ms", "invalid"]) {
      expect(isDriveLink(url)).toBe(false);
    }
  });

  it("shares links with viewers and archives by version without copying link tokens into audit history", async () => {
    const { d1, raw } = createFakeD1();
    seedUsers(raw);
    const env = makeEnv(d1);
    const { jwks, sign } = await createKeys();
    const app = createApp({ jwks });
    const research = await sign({ email: "research@example.com" });
    const viewer = await sign({ email: "view@example.com" });
    const request = (token: string, method: string, path = "", data?: unknown) =>
      app.request("/api/lib" + path, {
        method,
        headers: { "Cf-Access-Jwt-Assertion": token, "Content-Type": "application/json" },
        body: JSON.stringify(data),
      }, env);

    const doc = { symbol: "nvda", kind: "model", title: "Valuation", url: "https://fund.sharepoint.com/:x:/r/f?e=key" };
    expect((await request(viewer, "POST", "", doc)).status).toBe(403);
    expect((await request(research, "POST", "", { ...doc, url: "https://example.org/a" })).status).toBe(400);
    expect((await request(research, "POST", "", { ...doc, file: "data" })).status).toBe(400);
    expect((await request(research, "POST", "", { ...doc, createdBy: "pm" })).status).toBe(400);
    const created = await request(research, "POST", "", doc);
    expect(created.status).toBe(201);
    const { link } = await created.json() as { link: LibraryLink };
    expect(link).toMatchObject({ ...doc, symbol: "NVDA", createdBy: "RS", version: 1 });
    expect((await request(research, "POST", "", doc)).status).toBe(409);
    expect(await (await request(viewer, "GET")).json()).toEqual({ links: [link] });

    const path = "/" + link.id + "?version=";
    expect((await request(viewer, "DELETE", path + 1)).status).toBe(403);
    expect((await request(research, "DELETE", path + 2)).status).toBe(409);
    expect((await request(research, "DELETE", path + 1)).status).toBe(200);
    expect((await request(research, "DELETE", path + 1)).status).toBe(409);
    expect(await (await request(viewer, "GET")).json()).toEqual({ links: [] });
    expect(raw.prepare("SELECT version FROM lib_links").get()).toMatchObject({ version: 2 });
    const audit = raw.prepare("SELECT action, before, after FROM audit_log WHERE feature = 'lib' ORDER BY audit_id").all();
    expect(audit.map((a) => a["action"])).toEqual(["create", "archive"]);
    expect(JSON.stringify(audit)).not.toContain(doc.url);
  });
});
