import { isReserved, RESERVED_WORDS } from "./reserved";

describe("reserved", () => {
  it("lists the shell commands", () => {
    expect([...RESERVED_WORDS].sort()).toEqual(["GO", "HELP", "LAYOUT", "LOGOUT", "MENU", "SET"]);
  });
  it("matches case-insensitively", () => {
    expect(isReserved("help")).toBe(true);
    expect(isReserved("HEDGE")).toBe(false);
  });
});
