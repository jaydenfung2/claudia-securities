export interface GitCommitSummary {
  sha: string;
  date: string;
  subject: string;
}

export interface GitBuildInfo {
  branch: string;
  commit: string;
  mainCommit: string | null;
  aheadOfMain: GitCommitSummary[];
  recentInMain: GitCommitSummary[];
}

const DEFAULT_GIT_INFO: GitBuildInfo = {
  branch: "unknown",
  commit: "dev",
  mainCommit: null,
  aheadOfMain: [],
  recentInMain: [],
};

/** Identifies this build. The client compares it with the server's to spot a newer deploy. */
export const BUILD_ID: string = typeof __BUILD_ID__ === "string" ? __BUILD_ID__ : "dev";

/** App version from package.json baked in at build time. */
export const APP_VERSION: string = typeof __APP_VERSION__ === "string" ? __APP_VERSION__ : "0.0.0";

/** Branch and commit diff against main baked in at build time. */
export const GIT_INFO: GitBuildInfo =
  typeof __GIT_INFO__ === "object" && __GIT_INFO__ !== null ? __GIT_INFO__ : DEFAULT_GIT_INFO;
