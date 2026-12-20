import { parseCommand, type ParseContext } from "./parse";
import { fixtureRegistry, lookupTicker } from "./fixtures";

const base: ParseContext = { registry: fixtureRegistry(), activeTicker: null, lookupTicker };
const p = (input: string, over: Partial<ParseContext> = {}) =>
  parseCommand(input, { ...base, ...over });
const open = (command: string, ticker: string | null, subpage = "", options = {}, notices: string[] = []) => ({
  kind: "open", command, ticker, subpage, options, notices,
});

describe("parseCommand worked example (HEDGE)", () => {
  it("HEDGE -> default page, no ticker", async () => {
    expect(await p("HEDGE")).toEqual(open("HEDGE", null));
  });
  it("HEDGE LLY -> ticker", async () => {
    expect(await p("HEDGE LLY")).toEqual(open("HEDGE", "LLY"));
  });
  it("HEDGE LLY PUTS -> sub-page", async () => {
    expect(await p("HEDGE LLY PUTS")).toEqual(open("HEDGE", "LLY", "PUTS"));
  });
  it("HEDGE LLY PUTS tenor=3M -> option", async () => {
    expect(await p("HEDGE LLY PUTS tenor=3M")).toEqual(open("HEDGE", "LLY", "PUTS", { tenor: "3M" }));
  });
  it("HEDGE XYZ -> search", async () => {
    expect(await p("HEDGE XYZ")).toEqual({ kind: "search", text: "XYZ" });
  });
  it("HEDGE LLY FOO -> menu", async () => {
    expect(await p("HEDGE LLY FOO")).toEqual({ kind: "menu", command: "HEDGE", ticker: "LLY", notices: [] });
  });
});

describe("parseCommand rules", () => {
  it("empty input", async () => {
    expect(await p("")).toEqual({ kind: "empty" });
    expect(await p("   ")).toEqual({ kind: "empty" });
  });
  it("rule 1: case-insensitive; option keys lower, values keep case", async () => {
    expect(await p("hedge lly puts TENOR=3m")).toEqual(open("HEDGE", "LLY", "PUTS", { tenor: "3m" }));
  });
  it("rule 1: extra whitespace is ignored", async () => {
    expect(await p("  hedge   lly  ")).toEqual(open("HEDGE", "LLY"));
  });
  it("rule 2: aliases resolve to the canonical command", async () => {
    expect(await p("hdg lly")).toEqual(open("HEDGE", "LLY"));
  });
  it("rule 3: first word as ticker sets the active ticker", async () => {
    expect(await p("msft")).toEqual({ kind: "setTicker", ticker: "MSFT" });
    expect(await p("brk.b")).toEqual({ kind: "setTicker", ticker: "BRK.B" });
  });
  it("rule 3: no match opens search for the text", async () => {
    expect(await p("apple inc")).toEqual({ kind: "search", text: "APPLE INC" });
  });
  it("rule 4: sub-page without ticker uses the active ticker", async () => {
    expect(await p("HEDGE PUTS", { activeTicker: "LLY" })).toEqual(open("HEDGE", "LLY", "PUTS"));
  });
  it("rule 4: a ticker wins over a typed ticker only when typed", async () => {
    expect(await p("HEDGE MSFT", { activeTicker: "LLY" })).toEqual(open("HEDGE", "MSFT"));
  });
  it("rule 5: unknown options are dropped with a notice", async () => {
    expect(await p("HEDGE LLY foo=1 tenor=1M")).toEqual(
      open("HEDGE", "LLY", "", { tenor: "1M" }, ["Unknown option foo ignored"]),
    );
  });
  it("rule 5: options may come before positional words", async () => {
    expect(await p("HEDGE tenor=1M LLY")).toEqual(open("HEDGE", "LLY", "", { tenor: "1M" }));
  });
  it("rule 5: malformed and prototype-named options are dropped", async () => {
    const r = await p("HEDGE =1 constructor=1");
    expect(r).toEqual(open("HEDGE", null, "", {}, ["Malformed option =1 ignored", "Unknown option constructor ignored"]));
  });
  it("extra positional words produce a notice", async () => {
    expect(await p("HEDGE LLY PUTS MORE")).toEqual(open("HEDGE", "LLY", "PUTS", {}, ["Extra word MORE ignored"]));
  });
  it("rule 6: unknown sub-page opens the menu (ticker none)", async () => {
    expect(await p("RISK nope")).toEqual({ kind: "menu", command: "RISK", ticker: null, notices: [] });
  });
  it("rule 7: ticker given to a 'none' command explains", async () => {
    expect(await p("RISK MSFT")).toEqual({ kind: "error", message: "RISK takes no ticker." });
  });
  it("none-ticker features take sub-pages and ignore the active ticker", async () => {
    expect(await p("RISK factors", { activeTicker: "LLY" })).toEqual(open("RISK", null, "FACTORS"));
  });
  it("rule 7: required with no ticker and no active ticker explains", async () => {
    expect(await p("OPTS")).toEqual({ kind: "error", message: "OPTS needs a ticker, e.g. OPTS MSFT." });
    expect(await p("OPTS CHAIN")).toMatchObject({ kind: "error" });
  });
  it("rule 8: required uses the active ticker", async () => {
    expect(await p("OPTS", { activeTicker: "LLY" })).toEqual(open("OPTS", "LLY"));
    expect(await p("OPTS CHAIN exp=Jan27", { activeTicker: "LLY" })).toEqual(
      open("OPTS", "LLY", "CHAIN", { exp: "Jan27" }),
    );
  });
  it("rule 8: optional uses the active ticker", async () => {
    expect(await p("HEDGE", { activeTicker: "LLY" })).toEqual(open("HEDGE", "LLY"));
  });
  it("single word matching both a sub-page and a ticker prefers the sub-page", async () => {
    const collidingLookup = async (w: string) => (w === "PUTS" || w === "LLY" ? w : null);
    expect(await p("HEDGE PUTS", { activeTicker: "LLY", lookupTicker: collidingLookup })).toEqual(
      open("HEDGE", "LLY", "PUTS"),
    );
    expect(await p("HEDGE PUTS PUTS", { activeTicker: "LLY", lookupTicker: collidingLookup })).toEqual(
      open("HEDGE", "PUTS", "PUTS"),
    );
  });
});

describe("reserved shell commands", () => {
  it("HELP alone", async () => {
    expect(await p("help")).toEqual({ kind: "help", command: null });
  });
  it("HELP <COMMAND> and alias", async () => {
    expect(await p("HELP hedge")).toEqual({ kind: "help", command: "HEDGE" });
    expect(await p("HELP hdg")).toEqual({ kind: "help", command: "HEDGE" });
  });
  it("HELP KEYS shows only the keys", async () => {
    expect(await p("HELP keys")).toEqual({ kind: "help", command: "KEYS" });
  });
  it("HELP unknown is an error line", async () => {
    expect(await p("HELP NOPE")).toEqual({ kind: "error", message: "Unknown command NOPE." });
  });
  it("other reserved words are shell commands with args", async () => {
    expect(await p("set theme dark")).toEqual({ kind: "shell", command: "SET", args: ["THEME", "DARK"] });
    expect(await p("LOGOUT")).toEqual({ kind: "shell", command: "LOGOUT", args: [] });
    expect(await p("go hedge lly")).toEqual({ kind: "shell", command: "GO", args: ["HEDGE", "LLY"] });
    expect(await p("layout")).toMatchObject({ kind: "shell", command: "LAYOUT" });
    expect(await p("menu")).toMatchObject({ kind: "shell", command: "MENU" });
  });
});

describe("personal aliases", () => {
  const personalAliases = { h: "HEDGE", lp: "HEDGE LLY PUTS", hedge: "OPTS", msft: "RISK" };
  it("expands when the first word is not a command", async () => {
    expect(await p("h msft", { personalAliases })).toEqual(open("HEDGE", "MSFT"));
    expect(await p("lp tenor=3M", { personalAliases })).toEqual(open("HEDGE", "LLY", "PUTS", { tenor: "3M" }));
  });
  it("never overrides a real command or alias", async () => {
    expect(await p("HEDGE LLY", { personalAliases })).toEqual(open("HEDGE", "LLY"));
  });
  it("never overrides reserved words", async () => {
    expect(await p("help", { personalAliases: { help: "HEDGE" } })).toEqual({ kind: "help", command: null });
  });
  it("takes precedence over ticker lookup", async () => {
    expect(await p("msft", { personalAliases })).toEqual(open("RISK", null));
  });
  it("does not chain", async () => {
    const r = await p("a", { personalAliases: { a: "b", b: "HEDGE" } });
    expect(r).toEqual({ kind: "search", text: "B" });
  });
});
