/** Pure geometry helpers for window placement and keyboard navigation. */

export type Direction = "left" | "right" | "up" | "down";

export interface Rect {
  id: string;
  left: number;
  top: number;
  width: number;
  height: number;
}

/** Minimum window size (doc 11). */
export const MIN_WIDTH = 240;
export const MIN_HEIGHT = 160;

/** A new window splits along the longer side: wide windows go right, tall ones below. */
export function splitDirection(width: number, height: number): "right" | "below" {
  return width >= height ? "right" : "below";
}

const TOLERANCE = 2;

/**
 * Id of the group nearest to `fromId` in direction `dir`, or null. A candidate
 * must lie on that side (its near edge at or beyond the far edge of the origin,
 * give or take a couple of pixels for sashes). Candidates that overlap the
 * origin on the other axis win over those that only lie diagonally, then the
 * smaller gap, then the smaller offset between centres. When nothing lies
 * strictly on that side, the nearest group whose centre is on that side is used.
 */
export function findNeighbour(rects: Rect[], fromId: string, dir: Direction): string | null {
  const from = rects.find((r) => r.id === fromId);
  if (!from) return null;
  const horizontal = dir === "left" || dir === "right";
  const sign = dir === "right" || dir === "down" ? 1 : -1;

  // Along-axis helpers: start/end of the rect on the movement axis, and on the cross axis.
  const along = (r: Rect) => (horizontal ? { s: r.left, e: r.left + r.width } : { s: r.top, e: r.top + r.height });
  const cross = (r: Rect) => (horizontal ? { s: r.top, e: r.top + r.height } : { s: r.left, e: r.left + r.width });
  const centre = (r: Rect) => {
    const a = along(r);
    const c = cross(r);
    return { a: (a.s + a.e) / 2, c: (c.s + c.e) / 2 };
  };

  const f = along(from);
  const fc = cross(from);
  const fcentre = centre(from);

  interface Scored {
    id: string;
    overlap: boolean;
    gap: number;
    offset: number;
  }
  const strict: Scored[] = [];
  const loose: Scored[] = [];
  for (const r of rects) {
    if (r.id === fromId) continue;
    const a = along(r);
    const c = cross(r);
    const rc = centre(r);
    const overlap = c.s < fc.e - TOLERANCE && c.e > fc.s + TOLERANCE;
    const offset = Math.abs(rc.c - fcentre.c);
    const gap = sign > 0 ? a.s - f.e : f.s - a.e;
    if (gap >= -TOLERANCE) strict.push({ id: r.id, overlap, gap: Math.max(0, gap), offset });
    else if ((rc.a - fcentre.a) * sign > 0) loose.push({ id: r.id, overlap, gap: Math.abs(rc.a - fcentre.a), offset });
  }
  const pool = strict.length > 0 ? strict : loose;
  pool.sort((x, y) => Number(y.overlap) - Number(x.overlap) || x.gap - y.gap || x.offset - y.offset);
  return pool[0]?.id ?? null;
}

/** Dock position for a move in `dir`: the window lands on that side of its neighbour. */
export function dropPosition(dir: Direction): "left" | "right" | "top" | "bottom" {
  return dir === "up" ? "top" : dir === "down" ? "bottom" : dir;
}
