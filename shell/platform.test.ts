import { afterEach, describe, expect, it } from "vitest";
import { detectPlatform, keyNames } from "./platform";

afterEach(() => {
  delete window.__CLAUDIA_APP__;
});

describe("detectPlatform", () => {
  it("trusts the desktop app first", () => {
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "macos" };
    expect(detectPlatform({ platform: "Win32" })).toBe("mac");
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "windows" };
    expect(detectPlatform({ platform: "MacIntel" })).toBe("windows");
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "linux" };
    expect(detectPlatform({ platform: "MacIntel" })).toBe("linux");
  });

  it("uses userAgentData, then platform, then userAgent in a browser", () => {
    expect(detectPlatform({ userAgentData: { platform: "macOS" }, platform: "Win32" })).toBe("mac");
    expect(detectPlatform({ userAgentData: { platform: "" }, platform: "MacIntel" })).toBe("mac");
    expect(detectPlatform({ platform: "", userAgent: "Mozilla/5.0 (Macintosh; Intel Mac OS X 10_15)" })).toBe("mac");
    expect(detectPlatform({ platform: "Win32" })).toBe("windows");
    expect(detectPlatform({ userAgent: "Mozilla/5.0 (X11; Linux x86_64)" })).toBe("linux");
  });

  it("falls back to windows names", () => {
    expect(detectPlatform({})).toBe("windows");
    expect(detectPlatform(null)).toBe("windows");
  });
});

describe("keyNames", () => {
  it("names the keys as the platform does", () => {
    expect(keyNames("mac")).toEqual({ alt: "Option (⌥)", ctrl: "Control (⌃)" });
    expect(keyNames("windows")).toEqual({ alt: "Alt", ctrl: "Ctrl" });
    expect(keyNames("linux")).toEqual({ alt: "Alt", ctrl: "Ctrl" });
  });
});
