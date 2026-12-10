import { ApiError } from "./client";

export const CONFLICT_MESSAGE = "Someone else changed this. Refresh to see their version";

/** True when a versioned write was refused because the record changed (409). */
export function isConflict(e: unknown): boolean {
  return e instanceof ApiError && e.status === 409;
}

/**
 * One line for a failed call. With `versioned` (amend, cancel, edit), any 409 is the standard
 * conflict text. Otherwise the server's own line is used, for example the
 * "Your role cannot do this. Needs admin." text on a 403 or "VOD already exists on XLON." on a 409.
 */
export function errorText(e: unknown, opts: { versioned?: boolean } = {}): string {
  if (!(e instanceof ApiError)) return "Something went wrong.";
  if (opts.versioned && e.status === 409) return CONFLICT_MESSAGE;
  return e.message;
}
