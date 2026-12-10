import { beforeEach, describe, expect, it } from "vitest";
import { selectActiveTicker, useWindowsStore } from "./windowsStore";

const s = () => useWindowsStore.getState();
const open = (command: string, ticker: string | null = null, takesTicker = true) =>
  s().openWindow({ content: { kind: "open", command, subpage: "", options: {} }, ticker, takesTicker });

beforeEach(() => s().reset());

describe("windows store", () => {
  it("opens, focuses the newest and numbers windows in creation order", () => {
    const a = open("AAA");
    const b = open("BBB");
    expect(s().focusedId).toBe(b);
    s().focusByIndex(1);
    expect(s().focusedId).toBe(a);
    s().focusByIndex(9);
    expect(s().focusedId).toBe(a);
  });

  it("closing the focused window focuses a neighbour", () => {
    const a = open("AAA");
    const b = open("BBB");
    s().closeWindow(b);
    expect(s().focusedId).toBe(a);
    s().closeWindow(a);
    expect(s().focusedId).toBeNull();
  });

  it("cycles link groups 0 to 4 and back", () => {
    const a = open("AAA");
    const seen: number[] = [];
    for (let i = 0; i < 5; i++) {
      s().cycleLinkGroup(a);
      seen.push(s().windows[0]?.linkGroup ?? -1);
    }
    expect(seen).toEqual([1, 2, 3, 4, 0]);
  });

  it("a ticker set for a group reaches every ticker-taking window in it", () => {
    const a = open("AAA");
    const b = open("BBB");
    const c = open("CCC", null, false);
    for (const id of [a, b, c]) s().cycleLinkGroup(id);
    s().focusWindow(a);
    s().setActiveTicker("MSFT");
    const by = (id: string) => s().windows.find((w) => w.id === id);
    expect(by(a)?.ticker).toBe("MSFT");
    expect(by(b)?.ticker).toBe("MSFT");
    expect(by(c)?.ticker).toBeNull();
    expect(selectActiveTicker(s())).toBe("MSFT");
  });

  it("without a link group only the focused window follows", () => {
    const a = open("AAA");
    const b = open("BBB");
    s().focusWindow(a);
    s().setActiveTicker("LLY");
    expect(s().windows.find((w) => w.id === a)?.ticker).toBe("LLY");
    expect(s().windows.find((w) => w.id === b)?.ticker).toBeNull();
  });

  it("joining a group adopts its ticker", () => {
    const a = open("AAA");
    s().cycleLinkGroup(a);
    s().setActiveTicker("MSFT");
    const b = open("BBB");
    expect(s().windows.find((w) => w.id === b)?.linkGroup).toBe(1);
    expect(s().windows.find((w) => w.id === b)?.ticker).toBeNull();
    s().cycleLinkGroup(a);
    s().cycleLinkGroup(a);
    s().cycleLinkGroup(a);
    s().cycleLinkGroup(a);
    s().cycleLinkGroup(a); // back to group 1
    expect(s().windows.find((w) => w.id === a)?.linkGroup).toBe(1);
  });

  it("changes the sub-page of an open window only", () => {
    const a = open("AAA");
    s().setSubpage(a, "CHAIN");
    expect(s().windows[0]?.content).toMatchObject({ subpage: "CHAIN" });
    const h = s().openWindow({ content: { kind: "help", command: null } });
    s().setSubpage(h, "X");
    expect(s().windows[1]?.content).toEqual({ kind: "help", command: null });
  });

  it("merges options into an open window, null removes a key, others ignored", () => {
    const a = open("AAA");
    s().setOptions(a, { range: "1Y", size: "1W" });
    expect(s().windows[0]?.content).toMatchObject({ options: { range: "1Y", size: "1W" } });
    s().setOptions(a, { range: null, size: "1M" });
    expect((s().windows[0]?.content as { options: unknown }).options).toEqual({ size: "1M" });
    const h = s().openWindow({ content: { kind: "help", command: null } });
    s().setOptions(h, { x: "1" });
    expect(s().windows[1]?.content).toEqual({ kind: "help", command: null });
  });
});
