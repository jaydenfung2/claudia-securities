export interface BuildChannelEnv {
  CLAUDIA_BUILD_CHANNEL?: string | undefined;
  TARGET_ENV?: string | undefined;
  CLOUDFLARE_ENV?: string | undefined;
  GITHUB_REF_TYPE?: string | undefined;
  GITHUB_REF_NAME?: string | undefined;
}

/**
 * Resolves the display branch for build metadata, never returning detached "HEAD".
 * Explicit build channel env vars take precedence so CI tag and release builds
 * always record the right channel even on detached checkouts.
 */
export function resolveGitBranch(rawGitBranch: string | null | undefined, env: BuildChannelEnv = {}): string {
  const trimmed = rawGitBranch?.trim() ?? "";
  const resolvedRaw = trimmed && trimmed !== "HEAD" && trimmed !== "unknown" ? trimmed : null;
  const channel = env.CLAUDIA_BUILD_CHANNEL?.trim().toLowerCase() ?? "";

  if (channel === "stable" || channel === "main") return "main";
  if (channel === "experimental" || channel === "beta") return resolvedRaw ?? "experimental";
  if (resolvedRaw) return resolvedRaw;

  const refName = env.GITHUB_REF_NAME?.trim() ?? "";
  if (env.GITHUB_REF_TYPE === "tag" && /^v\d+\.\d+\.\d+$/.test(refName)) return "main";
  if (env.GITHUB_REF_TYPE === "branch" && refName) return refName;
  if (env.TARGET_ENV === "preview" || env.CLOUDFLARE_ENV === "preview") return "experimental";
  if (refName === "main") return "main";
  return "unknown";
}

/**
 * Determines whether the running build should display the Experimental badge.
 * In Tauri desktop builds, Rust sets `window.__CLAUDIA_APP__.experimental`
 * authoritatively from the bundle identifier so git metadata cannot override it.
 */
export function isExperimentalBuild({
  appInfo,
  branch,
  version,
}: {
  appInfo: { experimental?: boolean } | null;
  branch: string;
  version: string;
}): boolean {
  if (appInfo && typeof appInfo.experimental === "boolean") {
    return appInfo.experimental || version.includes("-");
  }
  if (version.includes("-")) return true;
  return branch !== "main" && branch !== "unknown" && branch !== "HEAD";
}
