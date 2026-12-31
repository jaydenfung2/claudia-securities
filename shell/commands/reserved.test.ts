import { isReserved, isReservedForFeature, RESERVED_WORDS } from "./reserved";

describe("reserved", () => {
  it("lists the shell commands", () => {
    expect([...RESERVED_WORDS].sort()).toEqual(["CLEAR", "CLR", "GO", "HELP", "LAYOUT", "LOGOUT", "MENU", "REFRESH", "SET"]);
  });
  it("matches case-insensitively", () => {
    expect(isReserved("help")).toBe(true);
    expect(isReserved("HEDGE")).toBe(false);
  });
  it("keeps KEYS for HELP KEYS, away from features", () => {
    expect(isReserved("KEYS")).toBe(false);
    expect(isReservedForFeature("keys")).toBe(true);
    expect(isReservedForFeature("HELP")).toBe(true);
    expect(isReservedForFeature("HEDGE")).toBe(false);
  });
});
