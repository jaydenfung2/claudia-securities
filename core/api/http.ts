import type { ZodType } from "zod";
import { ApiError } from "../../worker/errors";
import { rejectCreatedBy } from "../../worker/db/audit";

/** Reads a JSON body, rejects `created_by`, and validates it. Failures are 400s with one readable line. */
export async function parseBody<T>(req: Request, schema: ZodType<T>): Promise<T> {
  let body: unknown;
  try {
    body = await req.json();
  } catch {
    throw new ApiError("bad_request", "Send a JSON body.");
  }
  rejectCreatedBy(body);
  const parsed = schema.safeParse(body);
  if (!parsed.success) {
    const issue = parsed.error.issues[0];
    const where = issue && issue.path.length > 0 ? `${issue.path.join(".")}: ` : "";
    throw new ApiError("bad_request", `${where}${issue?.message ?? "Invalid request."}`);
  }
  return parsed.data;
}

/** Parses ?limit=. Absent gives the default; anything else must be a whole number from 1 up, capped at max. */
export function parseLimit(raw: string | undefined, fallback: number, max: number): number {
  if (raw === undefined || raw === "") return fallback;
  if (!/^\d+$/.test(raw) || Number(raw) < 1) throw new ApiError("bad_request", "limit must be a whole number from 1.");
  return Math.min(Number(raw), max);
}

export function isUniqueViolation(e: unknown): boolean {
  return e instanceof Error && /UNIQUE constraint failed/i.test(`${e.message} ${String((e as { cause?: unknown }).cause ?? "")}`);
}

export const newId = (prefix: string): string => `${prefix}_${crypto.randomUUID().replace(/-/g, "").slice(0, 20)}`;
