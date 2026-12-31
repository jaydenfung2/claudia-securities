import { describe, expect, it } from "vitest";
import { isExperimentalBuild, resolveGitBranch } from "./channel";

describe("resolveGitBranch", () => {
  it("resolves detached HEAD on a vX.Y.Z release tag to main", () => {
    expect(resolveGitBranch("HEAD", { GITHUB_REF_TYPE: "tag", GITHUB_REF_NAME: "v4.2.1" })).toBe("main");
  });

  it("resolves detached HEAD on a main branch ref to main", () => {
    expect(resolveGitBranch("HEAD", { GITHUB_REF_TYPE: "branch", GITHUB_REF_NAME: "main" })).toBe("main");
  });

  it("honours CLAUDIA_BUILD_CHANNEL=stable even on detached HEAD or another branch", () => {
    expect(resolveGitBranch("HEAD", { CLAUDIA_BUILD_CHANNEL: "stable" })).toBe("main");
    expect(resolveGitBranch("experimental", { CLAUDIA_BUILD_CHANNEL: "stable" })).toBe("main");
  });

  it("resolves CLAUDIA_BUILD_CHANNEL=beta to experimental when detached", () => {
    expect(resolveGitBranch("HEAD", { CLAUDIA_BUILD_CHANNEL: "beta" })).toBe("experimental");
    expect(resolveGitBranch("experimental", { CLAUDIA_BUILD_CHANNEL: "beta" })).toBe("experimental");
  });

  it("never returns detached HEAD when env is empty", () => {
    expect(resolveGitBranch("HEAD", {})).toBe("unknown");
    expect(resolveGitBranch("", {})).toBe("unknown");
    expect(resolveGitBranch(null, {})).toBe("unknown");
  });

  it("preserves real local branch names when no channel overrides them", () => {
    expect(resolveGitBranch("main", {})).toBe("main");
    expect(resolveGitBranch("experimental", {})).toBe("experimental");
  });
});

describe("isExperimentalBuild", () => {
  it("trusts desktop appInfo.experimental=false even if branch metadata is HEAD or experimental", () => {
    expect(isExperimentalBuild({ appInfo: { experimental: false }, branch: "HEAD", version: "4.2.1" })).toBe(false);
    expect(isExperimentalBuild({ appInfo: { experimental: false }, branch: "experimental", version: "4.2.1" })).toBe(false);
  });

  it("trusts desktop appInfo.experimental=true even if branch is main", () => {
    expect(isExperimentalBuild({ appInfo: { experimental: true }, branch: "main", version: "4.2.1" })).toBe(true);
  });

  it("treats prerelease versions as experimental on both desktop and web", () => {
    expect(isExperimentalBuild({ appInfo: { experimental: false }, branch: "main", version: "4.2.1-beta.1" })).toBe(true);
    expect(isExperimentalBuild({ appInfo: null, branch: "main", version: "4.2.1-beta.1" })).toBe(true);
  });

  it("handles web builds without appInfo without marking HEAD or unknown as experimental", () => {
    expect(isExperimentalBuild({ appInfo: null, branch: "main", version: "4.2.1" })).toBe(false);
    expect(isExperimentalBuild({ appInfo: null, branch: "HEAD", version: "4.2.1" })).toBe(false);
    expect(isExperimentalBuild({ appInfo: null, branch: "unknown", version: "4.2.1" })).toBe(false);
    expect(isExperimentalBuild({ appInfo: null, branch: "experimental", version: "4.2.1" })).toBe(true);
  });
});
