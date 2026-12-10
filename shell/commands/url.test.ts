import { parseCommand, type OpenResult } from "./parse";
import { fixtureRegistry, lookupTicker } from "./fixtures";
import { fromUrl, toUrl } from "./url";

const registry = fixtureRegistry();
const open = (o: Partial<OpenResult> & { command: string }): OpenResult => ({
  kind: "open", ticker: null, subpage: "", options: {}, notices: [], ...o,
});

describe("toUrl", () => {
  it.each([
    [{ command: "OPTS" }, "/opts"],
    [{ command: "OPTS", ticker: "MSFT" }, "/opts/MSFT"],
    [{ command: "OPTS", ticker: "MSFT", subpage: "CHAIN" }, "/opts/MSFT/chain"],
    [{ command: "OPTS", ticker: "MSFT", subpage: "CHAIN", options: { exp: "Jan27" } }, "/opts/MSFT/chain?exp=Jan27"],
    [{ command: "RISK", subpage: "FACTORS" }, "/risk/factors"],
    [{ command: "HEDGE", subpage: "PUTS" }, "/hedge/puts"],
  ])("%j -> %s", (r, url) => {
    expect(toUrl(open(r))).toBe(url);
  });
});

describe("fromUrl", () => {
  it.each([
    ["/opts", "", open({ command: "OPTS" })],
    ["/opts/MSFT", "", open({ command: "OPTS", ticker: "MSFT" })],
    ["/opts/msft/chain", "", open({ command: "OPTS", ticker: "MSFT", subpage: "CHAIN" })],
    ["/opts/MSFT/chain/", "?exp=Jan27", open({ command: "OPTS", ticker: "MSFT", subpage: "CHAIN", options: { exp: "Jan27" } })],
    ["/risk/factors", "", open({ command: "RISK", subpage: "FACTORS" })],
    ["/hdg/LLY", "", open({ command: "HEDGE", ticker: "LLY" })],
    ["/hedge/puts", "", open({ command: "HEDGE", subpage: "PUTS" })],
    ["/opts/BRK.B", "", open({ command: "OPTS", ticker: "BRK.B" })],
  ])("%s%s", (path, search, expected) => {
    expect(fromUrl(path, search, registry)).toEqual(expected);
  });
  it("drops undeclared options with a notice", () => {
    expect(fromUrl("/opts/MSFT", "?foo=1&EXP=x", registry)).toEqual(
      open({ command: "OPTS", ticker: "MSFT", options: { exp: "x" }, notices: ["Unknown option foo ignored"] }),
    );
  });
  it("unknown sub-page gives a menu", () => {
    expect(fromUrl("/opts/MSFT/nope", "", registry)).toEqual({ kind: "menu", command: "OPTS", ticker: "MSFT", notices: [] });
    expect(fromUrl("/risk/nope", "", registry)).toEqual({ kind: "menu", command: "RISK", ticker: null, notices: [] });
  });
  it("returns null for root and unknown commands", () => {
    expect(fromUrl("/", "", registry)).toBeNull();
    expect(fromUrl("/nope/x", "", registry)).toBeNull();
  });
  it("tolerates malformed escapes", () => {
    expect(fromUrl("/opts/%E0%A4%A", "", registry)).toMatchObject({ kind: "open", command: "OPTS" });
  });
});

describe("round trip", () => {
  const lines = [
    "OPTS MSFT", "OPTS MSFT CHAIN", "OPTS MSFT CHAIN exp=Jan27", "OPTS BRK.B",
    "HEDGE", "HEDGE LLY", "HEDGE LLY PUTS tenor=3M", "HEDGE PUTS", "RISK", "RISK FACTORS",
  ];
  it.each(lines)("command line -> url -> same result: %s", async (line) => {
    const r = await parseCommand(line, { registry, activeTicker: null, lookupTicker });
    if (r.kind !== "open") throw new Error("expected open");
    const [path = "", search = ""] = toUrl(r).split(/(?=\?)/);
    expect(fromUrl(path, search, registry)).toEqual(r);
  });
  it("url -> result -> url is stable", () => {
    for (const u of ["/opts/MSFT/chain?exp=Jan27", "/risk/factors", "/hedge/LLY/puts?tenor=3M", "/hedge"]) {
      const [path = "", search = ""] = u.split(/(?=\?)/);
      const r = fromUrl(path, search, registry);
      if (r?.kind !== "open") throw new Error("expected open");
      expect(toUrl(r)).toBe(u);
    }
  });
});
