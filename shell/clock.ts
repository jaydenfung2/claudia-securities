import { formatTimestamp } from "@shared/format";

/** "14:05:12 UK" from an ISO UTC string. */
export function formatClock(isoUtc: string): string {
  // formatTimestamp gives "10 Dec 2026 14:05:12 UK": drop the three date words.
  return formatTimestamp(isoUtc).split(" ").slice(3).join(" ");
}

export { formatTimestamp };
