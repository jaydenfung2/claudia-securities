// @vitest-environment node
import { describe, expect, it } from "vitest";
import { SecEdgar } from "./sec";
import { ProviderError } from "./types";

describe("SecEdgar", () => {
  it("sends the headers, returns null on 404 and throws a clean failed error otherwise", async () => {
    const seen: { url: string; headers: Headers }[] = [];
    let status = 200;
    const sec = new SecEdgar({
      userAgent: "UA test@example.com",
      fetch: (async (url: string, init?: RequestInit) => {
        seen.push({ url, headers: new Headers(init?.headers) });
        return new Response(status === 200 ? JSON.stringify({ name: "X" }) : "SECRET TEXT", { status });
      }) as unknown as typeof fetch,
    });
    expect(await sec.concept("0000000001", "us-gaap", "Assets")).toEqual({ name: "X" });
    expect(seen[0]?.url).toBe("https://data.sec.gov/api/xbrl/companyconcept/CIK0000000001/us-gaap/Assets.json");
    expect(seen[0]?.headers.get("User-Agent")).toBe("UA test@example.com");
    status = 404;
    expect(await sec.concept("0000000001", "us-gaap", "Assets")).toBeNull();
    status = 500;
    const err = await sec.submissions("0000000001").catch((e: unknown) => e);
    expect(err).toBeInstanceOf(ProviderError);
    expect((err as ProviderError).kind).toBe("failed");
    expect((err as Error).message).not.toContain("SECRET");
  });

  it("never has more than 5 requests in flight", async () => {
    let active = 0;
    let peak = 0;
    const sec = new SecEdgar({
      userAgent: "UA",
      fetch: (async () => {
        active++;
        peak = Math.max(peak, active);
        await new Promise((r) => setTimeout(r, 5));
        active--;
        return new Response("{}", { status: 200 });
      }) as unknown as typeof fetch,
    });
    await Promise.all(Array.from({ length: 20 }, (_, i) => sec.concept("1", "us-gaap", `T${i}`)));
    expect(peak).toBe(5);
  });

  it("maps a network error to failed", async () => {
    const sec = new SecEdgar({ userAgent: "UA", fetch: (async () => { throw new Error("boom"); }) as unknown as typeof fetch });
    await expect(sec.submissions("1")).rejects.toMatchObject({ kind: "failed" });
  });
});
