import { describe, expect, it } from "vitest";
import { compareSemver, parseSemver } from "./semver";

describe("semver", () => {
  it("parses versions and rejects junk", () => {
    expect(parseSemver("1.2.3")).toEqual({ major: 1, minor: 2, patch: 3, pre: [] });
    expect(parseSemver("v1.2.3-beta.4+build5")).toEqual({ major: 1, minor: 2, patch: 3, pre: ["beta", "4"] });
    for (const bad of ["", "1.2", "1.2.x", "a.b.c", "1.2.3.4"]) expect(parseSemver(bad)).toBeNull();
  });

  it("compares numerically, not as text", () => {
    expect(compareSemver("1.10.0", "1.9.0")).toBeGreaterThan(0);
    expect(compareSemver("0.0.1", "0.0.2")).toBeLessThan(0);
    expect(compareSemver("2.0.0", "2.0.0")).toBe(0);
    expect(compareSemver("2.0.0+a", "2.0.0+b")).toBe(0);
  });

  it("ranks a pre-release below its release and orders identifiers", () => {
    expect(compareSemver("1.0.0-beta.1", "1.0.0")).toBeLessThan(0);
    expect(compareSemver("1.0.0", "1.0.0-rc.1")).toBeGreaterThan(0);
    expect(compareSemver("1.0.0-beta.2", "1.0.0-beta.10")).toBeLessThan(0);
    expect(compareSemver("1.0.0-alpha", "1.0.0-beta")).toBeLessThan(0);
    expect(compareSemver("1.0.0-beta", "1.0.0-beta.1")).toBeLessThan(0);
    expect(compareSemver("1.0.0-1", "1.0.0-alpha")).toBeLessThan(0);
    expect(compareSemver("1.0.1-beta.1", "1.0.0")).toBeGreaterThan(0);
  });

  it("returns null for invalid input", () => {
    expect(compareSemver("nope", "1.0.0")).toBeNull();
  });
});
