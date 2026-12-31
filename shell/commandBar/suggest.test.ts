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
    expect(labels("cl")).toEqual(expect.arrayContaining(["CLR", "CLEAR"]));
    expect(labels("ref")).toEqual(["REFRESH"]);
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
    expect(labels("set ")).toEqual(["THEME", "TICKER"]);
    expect(labels("set theme d")).toEqual(["DARK"]);
    expect(labels("set ticker ")).toEqual(["NONE", "CLEAR"]);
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

import { mergeSuggestions, type Suggestion } from "./suggest";
const sg = (...labels: string[]): Suggestion[] => labels.map((l) => ({ insert: l, label: l, detail: "" }));
const names = (s: Suggestion[]) => s.map((x) => x.label);

describe("mergeSuggestions", () => {
  it("first word: commands, then tickers", () => {
    expect(names(mergeSuggestions(sg("A", "B"), sg("T1"), true, 8))).toEqual(["A", "B", "T1"]);
  });
  it("later words: tickers, then sub-pages", () => {
    expect(names(mergeSuggestions(sg("CHAIN"), sg("T1", "T2"), false, 8))).toEqual(["T1", "T2", "CHAIN"]);
  });
  it("many commands still leave up to three slots for tickers", () => {
    const cmds = sg("C1", "C2", "C3", "C4", "C5", "C6", "C7", "C8", "C9");
    expect(names(mergeSuggestions(cmds, sg("T1", "T2", "T3", "T4"), true, 8))).toEqual(["C1", "C2", "C3", "C4", "C5", "T1", "T2", "T3"]);
    expect(names(mergeSuggestions(cmds, sg("T1"), true, 8))).toEqual(["C1", "C2", "C3", "C4", "C5", "C6", "C7", "T1"]);
  });
  it("respects the maximum", () => {
    expect(mergeSuggestions(sg("A"), sg("1", "2", "3"), false, 2)).toHaveLength(2);
  });
});

describe("LAYOUT and HELP KEYS suggestions", () => {
  const empty = buildRegistry([]).registry;
  const labelsOf = (input: string) => suggest(input, empty).map((s) => s.label);
  it("suggests SAVE, DELETE, RESET and the presets after LAYOUT", () => {
    expect(labelsOf("layout ")).toEqual(expect.arrayContaining(["SAVE", "DELETE", "RESET", "BOOK", "REF"]));
    expect(labelsOf("layout s")).toEqual(["SAVE"]);
    expect(labelsOf("layout b")).toEqual(["BOOK"]);
    expect(suggest("layout r", empty).map((s) => s.insert)).toEqual(["layout RESET", "layout REF", "layout RESEARCH", "layout RISKHEDGE"]);
  });
  it("offers KEYS after HELP", () => {
    expect(labelsOf("help k")).toEqual(["KEYS"]);
  });
});
