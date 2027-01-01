import { describe, expect, it } from "vitest";
// @ts-expect-error plain .mjs script without types
import * as lib from "./release-lib.mjs";

const paths = [
  "/a/macos/Claudia.app.tar.gz",
  "/a/macos/Claudia.app.tar.gz.sig",
  "/a/dmg/Claudia Securities_0.2.1_universal.dmg",
  "/a/nsis/Claudia Securities_0.2.1_x64-setup.exe",
  "/a/nsis/Claudia Securities_0.2.1_x64-setup.exe.sig",
];

describe("versions", () => {
  it("compares with semver precedence", () => {
    expect(lib.compareVersions("0.2.1", "0.2.0")).toBeGreaterThan(0);
    expect(lib.compareVersions("0.2.1", "0.2.1-beta.1")).toBeGreaterThan(0);
    expect(lib.compareVersions("0.2.1-beta.1", "0.2.1")).toBeLessThan(0);
    expect(lib.compareVersions("0.2.1-beta.2", "0.2.1-beta.10")).toBeLessThan(0);
    expect(lib.compareVersions("0.2.0-beta.1", "0.2.0")).toBeLessThan(0);
    expect(lib.compareVersions("0.10.0", "0.9.9")).toBeGreaterThan(0);
    expect(lib.compareVersions("0.2.1", "0.2.1")).toBe(0);
  });
  it("accepts only X.Y.Z and X.Y.Z-beta.N for the app", () => {
    for (const v of ["0.2.1", "0.2.1-beta.1"]) expect(lib.isAllowedAppVersion(v)).toBe(true);
    for (const v of ["0.2", "v0.2.1", "0.2.1-rc.1", "0.2.1-beta", "junk", undefined]) expect(lib.isAllowedAppVersion(v)).toBe(false);
  });
  it("only lets prereleases go to beta", () => {
    expect(() => lib.assertChannelAllowed("0.2.1-beta.1", "stable")).toThrow(/beta/);
    expect(() => lib.assertChannelAllowed("0.2.1-beta.1", "beta")).not.toThrow();
    expect(() => lib.assertChannelAllowed("0.2.1", "stable")).not.toThrow();
    expect(() => lib.assertChannelAllowed("0.2.1", "nope")).toThrow();
  });
  it("names the release", () => {
    expect(lib.releaseTag("0.2.1")).toBe("desktop-v0.2.1");
    expect(lib.releaseTitle("0.2.1")).toBe("Claudia Securities 0.2.1");
  });
  it("computes consistent next versions for beta cycles and promotion", () => {
    expect(lib.nextAppVersion("4.3.6", "beta:minor")).toBe("4.4.0-beta.1");
    expect(lib.nextAppVersion("4.4.0-beta.1", "beta")).toBe("4.4.0-beta.2");
    expect(lib.nextAppVersion("4.4.0-beta.1", "beta:patch")).toBe("4.4.0-beta.2");
    expect(lib.nextAppVersion("4.4.0-beta.1", "beta:minor")).toBe("4.4.0-beta.2");
    expect(lib.nextAppVersion("4.4.0-beta.3", "stable")).toBe("4.4.0");
    expect(lib.nextAppVersion("4.4.0", "beta")).toBe("4.4.1-beta.1");
    expect(lib.nextAppVersion("4.4.1-beta.1", "beta:minor")).toBe("4.5.0-beta.1");
    expect(lib.nextAppVersion("4.4.1-beta.1", "beta:major")).toBe("5.0.0-beta.1");
    expect(lib.nextAppVersion("5.0.0-beta.1", "beta:major")).toBe("5.0.0-beta.2");
    expect(lib.nextAppVersion("4.4.0", "patch")).toBe("4.4.1");
    expect(lib.nextAppVersion("4.4.0", "minor")).toBe("4.5.0");
    expect(lib.nextAppVersion("4.4.0", "major")).toBe("5.0.0");
    expect(lib.nextAppVersion("4.4.0-beta.1", "4.4.0-beta.9")).toBe("4.4.0-beta.9");
    expect(() => lib.nextAppVersion("4.4.0", "stable")).toThrow(/already stable/);
    expect(() => lib.nextAppVersion("4.4.0", "nope")).toThrow(/keyword/);
    expect(() => lib.nextAppVersion("bad", "beta")).toThrow(/not valid/);
  });
});

describe("upload helpers", () => {
  it("detects the Mac arch from the path", () => {
    expect(lib.macArchFromPath("/t/universal-apple-darwin/release/bundle/dmg/a.dmg", "x64")).toBe("universal");
    expect(lib.macArchFromPath("/t/aarch64-apple-darwin/release/bundle/dmg/a.dmg", "x64")).toBe("aarch64");
    expect(lib.macArchFromPath("/t/x86_64-apple-darwin/release/bundle/dmg/a.dmg", "arm64")).toBe("x86_64");
    expect(lib.macArchFromPath("/t/release/bundle/dmg/a.dmg", "arm64")).toBe("aarch64");
    expect(lib.macArchFromPath("/t/release/bundle/dmg/a.dmg", "x64")).toBe("x86_64");
    expect(() => lib.macArchFromPath("/t/release/a.dmg", "ia32")).toThrow();
  });
  it("names uploaded files with the arch", () => {
    expect(lib.uploadNames("0.2.1", { macArch: "aarch64" })).toEqual({
      dmg: "Claudia-Securities_0.2.1_aarch64.dmg",
      macUpdater: "Claudia-Securities_0.2.1_aarch64.app.tar.gz",
    });
    expect(lib.uploadNames("0.2.1", { windows: true })).toEqual({ windows: "Claudia-Securities_0.2.1_x64-setup.exe" });
    expect(() => lib.uploadNames("0.2.1", { macArch: "ppc" })).toThrow();
  });
  it("round-trips the arch through the file name", () => {
    for (const arch of lib.MAC_ARCHES) {
      expect(lib.macArchFromName(lib.uploadNames("1.0.0", { macArch: arch }).dmg)).toBe(arch);
      expect(lib.macArchFromName(lib.uploadNames("1.0.0", { macArch: arch }).macUpdater)).toBe(arch);
    }
    expect(lib.macArchFromName("Claudia.app.tar.gz")).toBeNull();
  });
  it("spots stale builds", () => {
    expect(lib.nameHasVersion("/a/Claudia Securities_0.2.1_universal.dmg", "0.2.1")).toBe(true);
    expect(lib.nameHasVersion("/a/Claudia Securities_0.2.0_universal.dmg", "0.2.1")).toBe(false);
    expect(lib.nameHasVersion("/a/Claudia Securities_0.2.1-beta.1_x64-setup.exe", "0.2.1")).toBe(false);
  });
  it("reads owner and repo from a remote", () => {
    expect(lib.parseRepoSlug("https://github.com/acme/app.git")).toBe("acme/app");
    expect(lib.parseRepoSlug("git@github.com:acme/app.git\n")).toBe("acme/app");
    expect(lib.parseRepoSlug("http://x@127.0.0.1:1234/git/acme/app")).toBe("acme/app");
  });
});

describe("findArtifacts", () => {
  it("finds both platforms", () => {
    const a = lib.findArtifacts(paths);
    expect(a.mac).toEqual({
      updater: "/a/macos/Claudia.app.tar.gz",
      sig: "/a/macos/Claudia.app.tar.gz.sig",
      dmg: "/a/dmg/Claudia Securities_0.2.1_universal.dmg",
      arch: "universal",
    });
    expect(a.windows?.updater).toMatch(/-setup\.exe$/);
  });
  it("returns null for a missing platform", () => {
    expect(lib.findArtifacts(paths.slice(0, 3)).windows).toBeNull();
    expect(lib.findArtifacts(paths.slice(3)).mac).toBeNull();
  });
  it("throws when nothing is found", () => {
    expect(() => lib.findArtifacts([])).toThrow(/No Mac/);
  });
  it("reads a single-arch Mac build", () => {
    const p = [
      "/a/Claudia-Securities_0.2.1_aarch64.app.tar.gz",
      "/a/Claudia-Securities_0.2.1_aarch64.app.tar.gz.sig",
      "/a/Claudia-Securities_0.2.1_aarch64.dmg",
    ];
    expect(lib.findArtifacts(p).mac?.arch).toBe("aarch64");
    expect(lib.findArtifacts(paths).mac?.arch).toBe("universal");
  });
  it("warns about the missing platform", () => {
    const w = lib.missingPlatformWarnings(lib.findArtifacts(paths.slice(3)));
    expect(w).toHaveLength(1);
    expect(w[0]).toMatch(/Mac/);
    expect(lib.missingPlatformWarnings(lib.findArtifacts(paths.slice(0, 3)))[0]).toMatch(/Windows/);
    expect(lib.missingPlatformWarnings(lib.findArtifacts(paths))).toEqual([]);
  });
  it("throws when a signature is missing", () => {
    expect(() => lib.findArtifacts(paths.filter((p) => p !== "/a/macos/Claudia.app.tar.gz.sig"))).toThrow(/signature/);
    expect(() => lib.findArtifacts(paths.filter((p) => !p.endsWith("exe.sig")))).toThrow(/signature/);
  });
  it("throws when the dmg is missing", () => {
    expect(() => lib.findArtifacts(paths.filter((p) => !p.endsWith(".dmg")))).toThrow(/dmg/);
  });
});

describe("plannedUploads and releaseRows", () => {
  const a = lib.findArtifacts(paths);
  it("builds safe keys", () => {
    const keys = lib.plannedUploads("0.2.1-beta.3", a).map((u: { key: string }) => u.key);
    expect(keys).toEqual([
      "0.2.1-beta.3/darwin-universal/Claudia.app.tar.gz",
      "0.2.1-beta.3/darwin-universal/Claudia_Securities_0.2.1_universal.dmg",
      "0.2.1-beta.3/windows-x86_64/Claudia_Securities_0.2.1_x64-setup.exe",
    ]);
  });
  it("handles Windows only and a single-arch Mac", () => {
    const win = lib.findArtifacts(paths.slice(3));
    expect(lib.plannedUploads("0.2.1", win).map((u: { key: string }) => u.key)).toEqual([
      "0.2.1/windows-x86_64/Claudia_Securities_0.2.1_x64-setup.exe",
    ]);
    expect(lib.releaseRows("0.2.1", "beta", win, { windows: "w" }, "", "d")).toHaveLength(1);
    const arm = lib.findArtifacts([
      "/a/Claudia-Securities_0.2.1_aarch64.app.tar.gz",
      "/a/Claudia-Securities_0.2.1_aarch64.app.tar.gz.sig",
      "/a/Claudia-Securities_0.2.1_aarch64.dmg",
    ]);
    expect(lib.plannedUploads("0.2.1", arm).map((u: { key: string }) => u.key)).toEqual([
      "0.2.1/darwin-aarch64/Claudia-Securities_0.2.1_aarch64.app.tar.gz",
      "0.2.1/darwin-aarch64/Claudia-Securities_0.2.1_aarch64.dmg",
    ]);
    const rows = lib.releaseRows("0.2.1", "beta", arm, { mac: "m" }, "", "d");
    expect(rows.map((r: { arch: string }) => r.arch)).toEqual(["aarch64"]);
    expect(rows[0].file_key).toBe("0.2.1/darwin-aarch64/Claudia-Securities_0.2.1_aarch64.app.tar.gz");
  });
  it("makes three rows", () => {
    const rows = lib.releaseRows("0.2.1", "stable", a, { mac: "m", windows: "w" }, "n", "2026-01-01T00:00:00Z");
    expect(rows.map((r: { target: string; arch: string }) => `${r.target}/${r.arch}`)).toEqual([
      "darwin/x86_64",
      "darwin/aarch64",
      "windows/x86_64",
    ]);
    expect(rows[0].file_key).toBe("0.2.1/darwin-universal/Claudia.app.tar.gz");
    expect(rows[1].signature).toBe("m");
    expect(rows[2].signature).toBe("w");
    expect(rows[2].channel).toBe("stable");
  });
});

describe("upsertSql", () => {
  it("escapes single quotes", () => {
    const sql = lib.upsertSql({
      version: "1.0.0", channel: "beta", target: "darwin", arch: "x86_64",
      file_key: "k", signature: "s", notes: "it's new", pub_date: "d",
    });
    expect(sql).toContain("'it''s new'");
    expect(sql).toContain("ON CONFLICT(version, target, arch) DO UPDATE");
  });
});

describe("dbTargets and downloadBase", () => {
  it("stable goes to both databases", () => {
    expect(lib.dbTargets("stable")).toEqual([
      { name: "pm-prod", envArgs: [] },
      { name: "pm-preview", envArgs: ["--env", "preview"] },
    ]);
  });
  it("beta goes to preview only", () => {
    expect(lib.dbTargets("beta")).toEqual([{ name: "pm-preview", envArgs: ["--env", "preview"] }]);
  });
  it("picks the server", () => {
    expect(lib.downloadBase("stable")).toBe("https://pm-terminal.claudiasecurities.workers.dev");
    expect(lib.downloadBase("beta")).toBe("https://pm-terminal-preview.claudiasecurities.workers.dev");
    expect(() => lib.downloadBase("x")).toThrow();
  });
});

describe("planRelease", () => {
  const base = { base: "0.2.1", runNumber: 7 };
  it("makes a beta version from the run number", () => {
    expect(lib.betaVersion("0.2.1", 4)).toBe("0.2.1-beta.4");
    expect(() => lib.betaVersion("0.2.1", 0)).toThrow();
    expect(() => lib.betaVersion("0.2.1-beta.1", 1)).toThrow();
    expect(lib.compareVersions("0.2.1-beta.9", "0.2.1-beta.10")).toBeLessThan(0);
    expect(lib.compareVersions("0.2.1-beta.10", "0.2.1")).toBeLessThan(0);
    expect(lib.isAllowedAppVersion(lib.betaVersion("0.2.1", 12))).toBe(true);
  });
  it("releases a new stable version once", () => {
    expect(lib.planRelease({ ...base, channel: "stable", alreadyStable: false })).toMatchObject({ release: true, version: "0.2.1" });
    const skip = lib.planRelease({ ...base, channel: "stable", alreadyStable: true });
    expect(skip.release).toBe(false);
    expect(skip.reason).toBe("Version 0.2.1 is already released. Bump it with npm run app:version -- <next> to release again.");
  });
  it("releases betas until the version is stable", () => {
    expect(lib.planRelease({ ...base, channel: "beta", alreadyStable: false })).toMatchObject({ release: true, version: "0.2.1-beta.7" });
    const skip = lib.planRelease({ ...base, channel: "beta", alreadyStable: true });
    expect(skip.release).toBe(false);
    expect(skip.reason).toMatch(/already stable.*never be offered/);
  });
  it("rejects bad input", () => {
    expect(() => lib.planRelease({ ...base, channel: "nope", alreadyStable: false })).toThrow();
    expect(() => lib.planRelease({ ...base, base: "0.2.1-beta.1", channel: "beta", alreadyStable: false })).toThrow(/plain X.Y.Z/);
  });
});

describe("Tauri's real output names", () => {
  const real = [
    "/b/universal-apple-darwin/release/bundle/macos/Claudia Securities.app.tar.gz",
    "/b/universal-apple-darwin/release/bundle/macos/Claudia Securities.app.tar.gz.sig",
    "/b/universal-apple-darwin/release/bundle/dmg/Claudia Securities_0.2.1-beta.4_universal.dmg",
    "/b/release/bundle/nsis/Claudia Securities_0.2.1-beta.4_x64-setup.exe",
    "/b/release/bundle/nsis/Claudia Securities_0.2.1-beta.4_x64-setup.exe.sig",
  ];
  it("finds them and treats the nameless .app.tar.gz as universal", () => {
    const a = lib.findArtifacts(real);
    expect(a.mac?.arch).toBe("universal");
    expect(a.mac?.dmg).toMatch(/universal\.dmg$/);
    expect(a.windows?.updater).toMatch(/x64-setup\.exe$/);
    expect(lib.macArchFromName("Claudia Securities_0.2.1-beta.4_universal.dmg")).toBe("universal");
    expect(lib.macArchFromName("Claudia Securities.app.tar.gz")).toBeNull();
  });
  it("plans uploads and rows for a beta", () => {
    const a = lib.findArtifacts(real);
    expect(lib.plannedUploads("0.2.1-beta.4", a).map((u: { key: string }) => u.key)).toEqual([
      "0.2.1-beta.4/darwin-universal/Claudia_Securities.app.tar.gz",
      "0.2.1-beta.4/darwin-universal/Claudia_Securities_0.2.1-beta.4_universal.dmg",
      "0.2.1-beta.4/windows-x86_64/Claudia_Securities_0.2.1-beta.4_x64-setup.exe",
    ]);
  });
});
