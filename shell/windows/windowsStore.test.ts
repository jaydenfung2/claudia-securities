import { beforeEach, describe, expect, it } from "vitest";
import { selectActiveTicker, takePlacement, useWindowsStore, type WindowState } from "./windowsStore";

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

  describe("placement modes", () => {
    const help = { kind: "help", command: null } as const;

    it("split is the default and records the focused window as the reference", () => {
      const a = open("AAA");
      const b = s().openWindow({ content: help });
      expect(s().windows).toHaveLength(2);
      expect(takePlacement(b)).toEqual({ mode: "split", referenceId: a });
      expect(takePlacement(b)).toBeUndefined(); // cleared after use
    });

    it("with no focused window there is no reference", () => {
      const a = s().openWindow({ content: help });
      expect(takePlacement(a)).toEqual({ mode: "split", referenceId: null });
    });

    it("tab records the tab mode", () => {
      const a = open("AAA");
      const b = s().openWindow({ content: help, mode: "tab" });
      expect(takePlacement(b)).toEqual({ mode: "tab", referenceId: a });
    });

    it("replace changes the focused window in place and keeps its id, order and link group", () => {
      const a = open("AAA", "MSFT");
      const b = open("BBB", "LLY");
      s().cycleLinkGroup(b);
      takePlacement(b); // the dock would have placed it
      const id = s().openWindow({
        content: { kind: "open", command: "CCC", subpage: "", options: {} },
        ticker: "AAPL",
        takesTicker: true,
        mode: "replace",
      });
      expect(id).toBe(b);
      expect(s().windows.map((w) => w.id)).toEqual([a, b]);
      const w = s().windows[1];
      expect(w?.content).toMatchObject({ command: "CCC" });
      expect(w?.linkGroup).toBe(1);
      expect(w?.ticker).toBe("AAPL");
      expect(s().tickers[1]).toBe("AAPL");
      expect(s().focusedId).toBe(b);
      expect(takePlacement(id)).toBeUndefined();
    });

    it("replace by a window that takes no ticker clears the ticker", () => {
      const a = open("AAA", "MSFT");
      s().openWindow({ content: help, mode: "replace" });
      expect(s().windows[0]).toMatchObject({ id: a, ticker: null, takesTicker: false });
    });

    it("replace in a link group moves the group's other windows to the new ticker", () => {
      const a = open("AAA", "MSFT");
      const b = open("BBB", "MSFT");
      s().cycleLinkGroup(a);
      s().cycleLinkGroup(b);
      s().openWindow({
        content: { kind: "open", command: "BBB", subpage: "", options: {} },
        ticker: "LLY",
        takesTicker: true,
        mode: "replace",
      });
      expect(s().windows.map((w) => w.ticker)).toEqual(["LLY", "LLY"]);
    });

    it("replace with no focused window falls back to a split", () => {
      const id = s().openWindow({ content: help, mode: "replace" });
      expect(s().windows).toHaveLength(1);
      expect(takePlacement(id)).toEqual({ mode: "split", referenceId: null });
    });

    it("closing a window drops its pending hint", () => {
      open("AAA");
      const b = s().openWindow({ content: help });
      s().closeWindow(b);
      expect(takePlacement(b)).toBeUndefined();
    });
  });

  describe("load", () => {
    const win = (id: string): WindowState => ({
      id,
      content: { kind: "help", command: null },
      ticker: null,
      takesTicker: false,
      linkGroup: 0,
    });

    it("replaces windows, tickers and focus, and moves the id counter past restored ids", () => {
      open("OLD");
      s().load([win("w41"), win("w7")], { 0: null, 1: "MSFT", 2: null, 3: null, 4: null }, "w7");
      expect(s().windows.map((w) => w.id)).toEqual(["w41", "w7"]);
      expect(s().focusedId).toBe("w7");
      expect(s().tickers[1]).toBe("MSFT");
      const fresh = s().openWindow({ content: { kind: "search", text: "X" } });
      expect(fresh).toBe("w42");
    });

    it("falls back to the last window when the focused id is unknown", () => {
      s().load([win("w1"), win("w2")], { 0: null, 1: null, 2: null, 3: null, 4: null }, "nope");
      expect(s().focusedId).toBe("w2");
      s().load([], { 0: null, 1: null, 2: null, 3: null, 4: null }, null);
      expect(s().focusedId).toBeNull();
    });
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
