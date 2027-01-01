interface GitCommitSummary {
  sha: string;
  date: string;
  subject: string;
}

interface GitBuildInfo {
  branch: string;
  commit: string;
  mainCommit: string | null;
  aheadOfMain: GitCommitSummary[];
}

/** Replaced at build time by Vite `define` (see vite.config.ts). */
declare const __BUILD_ID__: string;
declare const __APP_VERSION__: string;
declare const __GIT_INFO__: GitBuildInfo;
declare const __DEV_HAS_FRED__: boolean | undefined;
declare const __DEV_HAS_TWELVEDATA__: boolean | undefined;
