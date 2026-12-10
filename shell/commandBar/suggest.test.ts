import { describe, expect, it } from "vitest";
import { buildRegistry } from "@shell/commands/registry";
import { fixtureRegistry } from "@shell/commands/fixtures";
import { accept, suggest, tickerPrefixOf } from "./suggest";
import { pushHistory } from "./historyStore";

const reg = fixtureRegistry();
const labels = (input: string) => suggest(input, reg).map((s) => s.label);

describe("suggest", () => {
  it("is empty for an empty bar", () => expect(labels("")).toEqual([]));
  it("matches commands, aliases and shell commands by prefix", () => {
    expect(labels("h")).toEqual(expect.arrayContaining(["HEDGE", "HDG", "HELP"]));
    expect(labels("lo")).toEqual(["LOGOUT"]);
    expect(suggest("hd", reg)[0]).toMatchObject({ label: "HDG" });
  });
  it("suggests sub-pages after a command, skipping the default page", () => {
    expect(labels("opts ")).toEqual(["CHAIN"]);
    expect(labels("opts msft ")).toEqual(["CHAIN"]);
    expect(labels("opts msft chain ")).toEqual([]);
    expect(labels("hedge msft p")).toEqual(["PUTS"]);
  });
  it("suggests option names", () => expect(labels("hedge msft puts t")).toEqual(["tenor="]));
  it("completes HELP and SET words", () => {
    expect(labels("help op")).toEqual(["OPTS"]);
    expect(labels("set ")).toEqual(["THEME"]);
    expect(labels("set theme d")).toEqual(["DARK"]);
  });
  it("works with an empty registry", () => {
    expect(suggest("he", buildRegistry([]).registry).map((s) => s.label)).toEqual(["HELP"]);
  });
  it("accept leaves a trailing space except after an option name", () => {
    expect(accept({ insert: "HELP", label: "HELP", detail: "" })).toBe("HELP ");
    expect(accept({ insert: "X tenor=", label: "tenor=", detail: "" })).toBe("X tenor=");
  });
  it("knows when the word could be a ticker", () => {
    expect(tickerPrefixOf("ms", reg)).toBe("ms");
    expect(tickerPrefixOf("hedge ll", reg)).toBe("ll");
    expect(tickerPrefixOf("risk ll", reg)).toBeNull();
    expect(tickerPrefixOf("hedge ", reg)).toBeNull();
  });
});

describe("pushHistory", () => {
  it("skips blanks and immediate repeats", () => {
    expect(pushHistory(["a"], "a")).toEqual(["a"]);
    expect(pushHistory(["a"], "  ")).toEqual(["a"]);
    expect(pushHistory(["a"], "b")).toEqual(["a", "b"]);
  });
});
