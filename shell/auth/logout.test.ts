import { afterEach, describe, expect, it, vi } from "vitest";
import { wipeLocalDataOnSignOut } from "./logout";

afterEach(() => {
  delete window.__CLAUDIA_SIGN_OUT__;
});

describe("wipeLocalDataOnSignOut", () => {
  it("calls the local layer's sign-out hook when there is one", () => {
    const wipe = vi.fn(() => Promise.resolve());
    window.__CLAUDIA_SIGN_OUT__ = wipe;
    wipeLocalDataOnSignOut();
    expect(wipe).toHaveBeenCalledOnce();
  });

  it("never throws, with no hook or a failing one", () => {
    expect(() => wipeLocalDataOnSignOut()).not.toThrow();
    window.__CLAUDIA_SIGN_OUT__ = () => Promise.reject(new Error("x"));
    expect(() => wipeLocalDataOnSignOut()).not.toThrow();
    window.__CLAUDIA_SIGN_OUT__ = () => {
      throw new Error("sync throw");
    };
    expect(() => wipeLocalDataOnSignOut()).not.toThrow();
  });
});
