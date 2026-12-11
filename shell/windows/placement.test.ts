import { describe, expect, it } from "vitest";
import { dropPosition, findNeighbour, splitDirection, type Rect } from "./placement";

const r = (id: string, left: number, top: number, width: number, height: number): Rect => ({ id, left, top, width, height });

describe("splitDirection", () => {
  it("splits wide windows to the right and tall ones below", () => {
    expect(splitDirection(800, 400)).toBe("right");
    expect(splitDirection(400, 400)).toBe("right");
    expect(splitDirection(300, 600)).toBe("below");
  });
});

describe("findNeighbour", () => {
  // A | B on top, C across the bottom.
  const grid = [r("A", 0, 0, 400, 300), r("B", 400, 0, 400, 300), r("C", 0, 300, 800, 300)];

  it("finds the group on each side", () => {
    expect(findNeighbour(grid, "A", "right")).toBe("B");
    expect(findNeighbour(grid, "B", "left")).toBe("A");
    expect(findNeighbour(grid, "A", "down")).toBe("C");
    expect(findNeighbour(grid, "C", "up")).toBe("A");
  });

  it("returns null when nothing lies in that direction", () => {
    expect(findNeighbour(grid, "A", "left")).toBeNull();
    expect(findNeighbour(grid, "A", "up")).toBeNull();
    expect(findNeighbour(grid, "C", "down")).toBeNull();
    expect(findNeighbour(grid, "missing", "left")).toBeNull();
  });

  it("prefers the nearest group, then the one overlapping the origin", () => {
    const row = [r("A", 0, 0, 200, 600), r("B", 200, 0, 200, 300), r("C", 200, 300, 200, 300), r("D", 400, 0, 200, 600)];
    expect(findNeighbour(row, "A", "right")).toBe("B"); // C ties on gap and overlap, B is nearer in centre
    expect(findNeighbour(row, "D", "left")).toBe("B");
    expect(findNeighbour(row, "C", "up")).toBe("B");
    expect(findNeighbour(row, "B", "right")).toBe("D");
  });

  it("treats a sash-wide gap as touching and prefers an overlapping group over a diagonal one", () => {
    const rects = [r("A", 0, 0, 300, 300), r("B", 301, 400, 300, 200), r("C", 303, 0, 300, 300)];
    expect(findNeighbour(rects, "A", "right")).toBe("C");
  });

  it("falls back to the nearest centre on that side when groups overlap", () => {
    const rects = [r("A", 0, 0, 500, 300), r("B", 300, 0, 500, 300)];
    expect(findNeighbour(rects, "A", "right")).toBe("B");
    expect(findNeighbour(rects, "B", "left")).toBe("A");
  });
});

describe("dropPosition", () => {
  it("maps keyboard directions to dock positions", () => {
    expect(dropPosition("up")).toBe("top");
    expect(dropPosition("down")).toBe("bottom");
    expect(dropPosition("left")).toBe("left");
    expect(dropPosition("right")).toBe("right");
  });
});
