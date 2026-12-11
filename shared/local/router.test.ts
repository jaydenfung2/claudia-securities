import { beforeEach, describe, expect, it } from "vitest";
import { clearLocalRoutes, matchLocalRoute, registerLocalRoutes } from "./router";

const h = (name: string) => async () => name;

describe("local router", () => {
  beforeEach(() => clearLocalRoutes());

  it("matches static and :param segments, URI-decoding params", () => {
    registerLocalRoutes([{ pattern: "/api/market/history/:listingId", handler: h("a") }]);
    expect(matchLocalRoute("/api/market/history/XNAS%3ANVDA")?.params).toEqual({ listingId: "XNAS:NVDA" });
    expect(matchLocalRoute("/api/market/history")).toBeNull();
    expect(matchLocalRoute("/api/market/history/a/b")).toBeNull();
    expect(matchLocalRoute("/api/other/history/x")).toBeNull();
  });

  it("matches in registration order", async () => {
    registerLocalRoutes([
      { pattern: "/api/x/search", handler: h("static") },
      { pattern: "/api/x/:id", handler: h("param") },
    ]);
    const first = matchLocalRoute("/api/x/search");
    expect(await first?.route.handler({ path: "", params: {}, query: new URLSearchParams() })).toBe("static");
    expect(matchLocalRoute("/api/x/other")?.params).toEqual({ id: "other" });
  });

  it("re-registering a pattern replaces its handler in place", async () => {
    registerLocalRoutes([{ pattern: "/api/a", handler: h("one") }]);
    registerLocalRoutes([{ pattern: "/api/a", handler: h("two") }]);
    expect(await matchLocalRoute("/api/a")?.route.handler({ path: "", params: {}, query: new URLSearchParams() })).toBe("two");
  });

  it("keeps a malformed escape as it is", () => {
    registerLocalRoutes([{ pattern: "/api/a/:x", handler: h("a") }]);
    expect(matchLocalRoute("/api/a/%E0%A4%A")?.params).toEqual({ x: "%E0%A4%A" });
  });
});
