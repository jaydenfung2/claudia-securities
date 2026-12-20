import { describe, expect, it } from "vitest";
import { buildAuditQueryUrl, diffAuditJson, prettyPrintAuditJson, summarizeDiff } from "../auditDiff";

describe("auditDiff — diffAuditJson", () => {
  it("detects added, removed, changed, and unchanged keys in sorted order", () => {
    const before = JSON.stringify({
      symbol: "AAPL",
      price: "180.00",
      note: "old note",
      version: 1,
    });
    const after = JSON.stringify({
      symbol: "AAPL",
      price: "185.50",
      approvedBy: "JF",
      version: 2,
    });

    const rows = diffAuditJson(before, after);
    expect(rows).toEqual([
      { key: "approvedBy", before: null, after: "JF", kind: "added" },
      { key: "note", before: "old note", after: null, kind: "removed" },
      { key: "price", before: "180.00", after: "185.50", kind: "changed" },
      { key: "symbol", before: "AAPL", after: "AAPL", kind: "same" },
      { key: "version", before: "1", after: "2", kind: "changed" },
    ]);

    expect(summarizeDiff(rows)).toEqual({ added: 1, removed: 1, changed: 2, same: 1 });
  });

  it("treats nested objects with reordered keys as unchanged", () => {
    const before = JSON.stringify({ meta: { a: 1, b: 2 }, tags: ["x", "y"] });
    const after = JSON.stringify({ meta: { b: 2, a: 1 }, tags: ["x", "y"] });
    const rows = diffAuditJson(before, after);
    expect(rows.every((r) => r.kind === "same")).toBe(true);
  });

  it("handles create (null before) and delete (null after) gracefully", () => {
    const created = diffAuditJson(null, JSON.stringify({ id: "t1", qty: "10" }));
    expect(created).toEqual([
      { key: "id", before: null, after: "t1", kind: "added" },
      { key: "qty", before: null, after: "10", kind: "added" },
    ]);

    const deleted = diffAuditJson(JSON.stringify({ id: "t1" }), null);
    expect(deleted).toEqual([{ key: "id", before: "t1", after: null, kind: "removed" }]);

    expect(diffAuditJson(null, null)).toEqual([]);
    expect(diffAuditJson("", "   ")).toEqual([]);
  });

  it("falls back gracefully on invalid JSON without throwing", () => {
    const rows = diffAuditJson("{broken", '{"ok":true}');
    expect(rows).toEqual([
      { key: "(raw)", before: "{broken", after: '{"ok":true}', kind: "changed" },
    ]);

    const sameInvalid = diffAuditJson("not-json", "not-json");
    expect(sameInvalid).toEqual([
      { key: "(raw)", before: "not-json", after: "not-json", kind: "same" },
    ]);

    const addedInvalid = diffAuditJson(null, "{bad");
    expect(addedInvalid).toEqual([
      { key: "(raw)", before: null, after: "{bad", kind: "added" },
    ]);
  });

  it("handles non-object JSON arrays and primitives", () => {
    expect(diffAuditJson("[1,2]", "[1,3]")).toEqual([
      { key: "$value", before: "[1,2]", after: "[1,3]", kind: "changed" },
    ]);
    expect(diffAuditJson(null, "42")).toEqual([
      { key: "$value", before: null, after: "42", kind: "added" },
    ]);
    expect(diffAuditJson('{"a":1}', "[1]")).toEqual([
      { key: "$value", before: '{"a":1}', after: "[1]", kind: "changed" },
    ]);
  });
});

describe("auditDiff — helpers", () => {
  it("pretty-prints valid JSON and preserves invalid raw text", () => {
    expect(prettyPrintAuditJson('{"a":1}')).toBe('{\n  "a": 1\n}');
    expect(prettyPrintAuditJson("{bad")).toBe("{bad");
    expect(prettyPrintAuditJson(null)).toBe("(null)");
  });

  it("builds encoded /api/audit query strings", () => {
    const url = buildAuditQueryUrl({
      user: " JF ",
      table: "trades",
      action: "create",
      from: "2026-12-01",
      to: "2026-12-20",
      limit: 100,
    });
    expect(url).toBe("/api/audit?user=JF&table=trades&action=create&from=2026-12-01&to=2026-12-20&limit=100");
    expect(buildAuditQueryUrl({})).toBe("/api/audit?limit=200");
  });
});
