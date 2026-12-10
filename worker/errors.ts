import type { ContentfulStatusCode } from "hono/utils/http-status";

export type ErrorCode =
  | "unauthenticated"
  | "forbidden"
  | "conflict"
  | "bad_request"
  | "not_found"
  | "internal";

const STATUS: Record<ErrorCode, ContentfulStatusCode> = {
  unauthenticated: 401,
  forbidden: 403,
  conflict: 409,
  bad_request: 400,
  not_found: 404,
  internal: 500,
};

export const CONFLICT_MESSAGE = "Someone else changed this. Refresh to see their version";

export class ApiError extends Error {
  readonly code: ErrorCode;
  readonly status: ContentfulStatusCode;
  constructor(code: ErrorCode, message: string) {
    super(message);
    this.code = code;
    this.status = STATUS[code];
  }
}

export const conflictError = () => new ApiError("conflict", CONFLICT_MESSAGE);

export function errorBody(code: ErrorCode, message: string) {
  return { error: { code, message } };
}
