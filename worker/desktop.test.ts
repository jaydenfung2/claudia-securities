// @vitest-environment node
import { beforeEach, describe, expect, it } from "vitest";
import { createApp } from "./index";
import { createFakeD1, createKeys, makeEnv, seedUsers } from "./testing";
import type { Env } from "./types";

let ctx: ReturnType<typeof createFakeD1>;
const files = new Map<string, Uint8Array>();

const fakeBucket = {
  async get(key: string) {
    const bytes = files.get(key);
    if (!bytes) return null;
    return { body: new Blob([bytes]).stream(), size: bytes.length, httpEtag: '"etag1"' };
  },
} as unknown as R2Bucket;

function release(version: string, channel: string, target = "darwin", arch = "aarch64", fileKey = `${version}/app.tar.gz`) {
  ctx.raw
    .prepare(
      `INSERT INTO desktop_releases (version, channel, target, arch, file_key, signature, notes, pub_date)
       VALUES (?, ?, ?, ?, ?, ?, ?, ?)`,
    )
    .run(version, channel, target, arch, fileKey, `sig-${version}`, `notes ${version}`, "2026-12-01T00:00:00Z");
}

const call = (path: string, env: Partial<Env> = {}) =>
  createApp().fetch(new Request(`https://pm.example.com${path}`), makeEnv(ctx.d1, { DESKTOP_FILES: fakeBucket, ...env }));

beforeEach(() => {
  ctx = createFakeD1();
  files.clear();
});

describe("/desktop/update", () => {
  it("answers 204 when there is no release or nothing newer, without login", async () => {
    expect((await call("/desktop/update/darwin/aarch64/1.0.0")).status).toBe(204);
    release("1.0.0", "stable");
    expect((await call("/desktop/update/darwin/aarch64/1.0.0")).status).toBe(204);
    expect((await call("/desktop/update/darwin/aarch64/1.1.0")).status).toBe(204);
  });

  it("returns the Tauri updater shape for a newer release", async () => {
    release("1.2.0", "stable");
    const res = await call("/desktop/update/darwin/aarch64/1.1.0?channel=stable");
    expect(res.status).toBe(200);
    expect(await res.json()).toEqual({
      version: "1.2.0",
      notes: "notes 1.2.0",
      pub_date: "2026-12-01T00:00:00Z",
      url: "https://pm.example.com/desktop/files/1.2.0/app.tar.gz",
      signature: "sig-1.2.0",
    });
  });

  it("picks the highest version by semver, not text", async () => {
    release("1.9.0", "stable");
    release("1.10.0", "stable");
    const body = (await (await call("/desktop/update/darwin/aarch64/1.0.0")).json()) as { version: string };
    expect(body.version).toBe("1.10.0");
  });

  it("keeps beta releases away from stable and shows the best of both to beta", async () => {
    release("1.1.0", "stable");
    release("1.2.0-beta.1", "beta");
    const stable = (await (await call("/desktop/update/darwin/aarch64/1.0.0?channel=stable")).json()) as { version: string };
    expect(stable.version).toBe("1.1.0");
    const unknown = (await (await call("/desktop/update/darwin/aarch64/1.0.0?channel=nightly")).json()) as { version: string };
    expect(unknown.version).toBe("1.1.0");
    const beta = (await (await call("/desktop/update/darwin/aarch64/1.0.0?channel=beta")).json()) as { version: string };
    expect(beta.version).toBe("1.2.0-beta.1");
    release("1.2.0", "stable");
    const betaAfter = (await (await call("/desktop/update/darwin/aarch64/1.0.0?channel=beta")).json()) as { version: string };
    expect(betaAfter.version).toBe("1.2.0");
  });

  it("only offers releases for the same target and arch", async () => {
    release("2.0.0", "stable", "windows", "x86_64");
    expect((await call("/desktop/update/darwin/aarch64/1.0.0")).status).toBe(204);
    expect((await call("/desktop/update/windows/x86_64/1.0.0")).status).toBe(200);
  });

  it.each([
    ["/desktop/update/plan9/aarch64/1.0.0"],
    ["/desktop/update/darwin/arm/1.0.0"],
    ["/desktop/update/darwin/aarch64/not-a-version"],
  ])("rejects bad params with 400: %s", async (path) => {
    const res = await call(path);
    expect(res.status).toBe(400);
    expect(await res.json()).toMatchObject({ error: { code: "bad_request" } });
  });
});

describe("/desktop/files", () => {
  it("streams a file from R2 as octet-stream with cache headers", async () => {
    files.set("1.2.0/app.tar.gz", new Uint8Array([1, 2, 3]));
    const res = await call("/desktop/files/1.2.0/app.tar.gz");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toBe("application/octet-stream");
    expect(res.headers.get("Cache-Control")).toContain("max-age");
    expect(res.headers.get("Content-Length")).toBe("3");
    expect(new Uint8Array(await res.arrayBuffer())).toEqual(new Uint8Array([1, 2, 3]));
  });

  it("answers 404 for a missing file or a path that climbs out", async () => {
    const res = await call("/desktop/files/nope.bin");
    expect(res.status).toBe(404);
    expect(await res.json()).toMatchObject({ error: { code: "not_found" } });
    expect((await call("/desktop/files/%2E%2E/secret")).status).toBe(404);
    expect((await call("/desktop/files/")).status).toBe(404);
  });
});

describe("/api/meta", () => {
  it("needs login and returns the build id and minimum app version", async () => {
    seedUsers(ctx.raw);
    const keys = await createKeys();
    const app = createApp({ jwks: keys.jwks });
    const anon = await app.fetch(new Request("https://pm.example.com/api/meta"), makeEnv(ctx.d1));
    expect(anon.status).toBe(401);
    const headers = { "Cf-Access-Jwt-Assertion": await keys.sign() };
    const res = await app.fetch(new Request("https://pm.example.com/api/meta", { headers }), makeEnv(ctx.d1, { MIN_APP_VERSION: "1.2.0" }));
    expect(await res.json()).toEqual({ buildId: "test-build", minAppVersion: "1.2.0" });
    const dflt = await app.fetch(new Request("https://pm.example.com/api/meta", { headers }), makeEnv(ctx.d1));
    expect(await dflt.json()).toMatchObject({ minAppVersion: "0.0.0" });
  });
});

describe("/desktop/signed-in", () => {
  it("serves a tiny uncached page with no data", async () => {
    const res = await call("/desktop/signed-in");
    expect(res.status).toBe(200);
    expect(res.headers.get("Content-Type")).toContain("text/html");
    expect(res.headers.get("Cache-Control")).toBe("no-store");
    const text = await res.text();
    expect(text).toContain("Signed in. You can close this window.");
    expect(text.length).toBeLessThan(500);
  });
});
