import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { buildCsv, buildMarkdown, buildTsv, DataTable, sanitizeCsvText, type Column } from "./DataTable";

afterEach(cleanup);

interface Row {
  id: string;
  sym: string;
  qty: number;
}
const rows: Row[] = [
  { id: "a", sym: "MSFT", qty: 10 },
  { id: "b", sym: "AAPL", qty: 300 },
  { id: "c", sym: "VOD", qty: 5 },
];
const columns: Column<Row>[] = [
  { key: "sym", header: "Symbol", render: (r) => r.sym, sortValue: (r) => r.sym },
  { key: "qty", header: "Quantity", numeric: true, render: (r) => String(r.qty), sortValue: (r) => r.qty },
  { key: "plain", header: "Plain", render: () => "x" },
];

const symbols = () => screen.getAllByRole("row").slice(1).map((r) => within(r).getAllByRole("cell")[0]?.textContent);

describe("DataTable", () => {
  it("sorts by a header click, toggles direction and shows an arrow", async () => {
    render(<DataTable label="t" columns={columns} rows={rows} rowKey={(r) => r.id} />);
    expect(symbols()).toEqual(["MSFT", "AAPL", "VOD"]);
    await userEvent.click(screen.getByRole("button", { name: /Symbol/ }));
    expect(symbols()).toEqual(["AAPL", "MSFT", "VOD"]);
    expect(screen.getByRole("columnheader", { name: /Symbol/ }).getAttribute("aria-sort")).toBe("ascending");
    expect(screen.getByRole("columnheader", { name: /Symbol/ }).textContent).toContain("▲");
    await userEvent.click(screen.getByRole("button", { name: /Symbol/ }));
    expect(symbols()).toEqual(["VOD", "MSFT", "AAPL"]);
    expect(screen.getByRole("columnheader", { name: /Symbol/ }).textContent).toContain("▼");
  });

  it("sorts numbers as numbers and applies initialSort", async () => {
    render(<DataTable label="t" columns={columns} rows={rows} rowKey={(r) => r.id} initialSort={{ key: "qty", dir: "desc" }} />);
    expect(symbols()).toEqual(["AAPL", "MSFT", "VOD"]);
  });

  it("has no sort button on unsortable columns and right-aligns numeric ones", () => {
    render(<DataTable label="t" columns={columns} rows={rows} rowKey={(r) => r.id} />);
    expect(screen.queryByRole("button", { name: "Plain" })).toBeNull();
    expect(screen.getByRole("columnheader", { name: /Quantity/ }).className).toContain("num");
    expect(screen.getAllByRole("cell")[1]?.className).toContain("num");
  });

  it("renders totals rows with the key total marked", () => {
    render(
      <DataTable
        label="t"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        totals={[{ key: "t", cells: { sym: "Total", qty: "315" }, accent: ["qty"] }]}
      />,
    );
    const totalRow = screen.getByText("Total").closest("tr");
    expect(totalRow?.className).toContain("ui-table__totals");
    expect(screen.getByText("315").className).toContain("ui-table__key-total");
  });

  it("clicks, moves with Up and Down, and activates with Enter", async () => {
    const onRowClick = vi.fn();
    render(<DataTable label="t" columns={columns} rows={rows} rowKey={(r) => r.id} onRowClick={onRowClick} selectedKey="b" />);
    const body = screen.getAllByRole("row").slice(1);
    expect(body[1]?.getAttribute("aria-selected")).toBe("true");
    expect(body[1]?.className).toContain("ui-table__row--selected");
    body[0]?.focus();
    await userEvent.keyboard("{ArrowDown}");
    expect(document.activeElement).toBe(body[1]);
    await userEvent.keyboard("{ArrowDown}{ArrowDown}");
    expect(document.activeElement).toBe(body[2]);
    await userEvent.keyboard("{ArrowUp}{Enter}");
    expect(onRowClick).toHaveBeenLastCalledWith(rows[1]);
    await userEvent.click(body[2]!);
    expect(onRowClick).toHaveBeenLastCalledWith(rows[2]);
  });

  it("applies a row class", () => {
    render(<DataTable label="t" columns={columns} rows={rows} rowKey={(r) => r.id} rowClassName={(r) => (r.id === "a" ? "muted" : undefined)} />);
    expect(screen.getAllByRole("row")[1]?.className).toContain("muted");
  });

  it("exports escaped RFC-4180 CSV and renders the Export CSV button when enabled", () => {
    const csv = buildCsv(
      [
        { key: "name", header: "Name", render: (r) => r.sym, sortValue: (r) => r.sym },
        { key: "qty", header: "Qty", numeric: true, render: (r) => String(r.qty), csvValue: (r) => r.qty },
      ],
      [{ id: "1", sym: 'ACME, "Inc"', qty: 42 }],
    );
    expect(csv).toBe('Name,Qty\r\n"ACME, ""Inc""",42');
    render(<DataTable label="Positions" columns={columns} rows={rows} rowKey={(r) => r.id} exportCsv />);
    expect(screen.getByRole("button", { name: "Export CSV" })).toBeTruthy();
  });

  it("normalizes non-ASCII typography to ASCII, honors csvHeader and csvExclude across exports", () => {
    expect(sanitizeCsvText("FX → GBP · Val (£) ← £10 – 5 — 2 − 1")).toBe("FX -> GBP | Val (GBP) <- GBP10 - 5 - 2 - 1");
    const exportCols: Column<{ id: string; fx: string; val: string; act: string }>[] = [
      { key: "fx", header: "FX (→GBP)", render: (r) => r.fx, csvValue: (r) => r.fx },
      { key: "val", header: "Value (£)", csvHeader: "Value (GBP)", numeric: true, render: (r) => r.val, csvValue: (r) => r.val },
      { key: "act", header: "Actions", csvExclude: true, render: () => "Edit" },
    ];
    const data = [{ id: "1", fx: "–", val: "−£12.50 · ok", act: "Edit" }];
    expect(buildCsv(exportCols, data)).toBe("FX (->GBP),Value (GBP)\r\n-,-GBP12.50 | ok");
    expect(buildTsv(exportCols, data)).toBe("FX (→GBP)\tValue (£)\n–\t−£12.50 · ok");
    expect(buildMarkdown(exportCols, data)).toBe("| FX (→GBP) | Value (£) |\n| --- | ---: |\n| – | −£12.50 · ok |");
  });

  it("passes sorted rows to custom onExportCsv handler", async () => {
    const onExportCsv = vi.fn();
    render(
      <DataTable
        label="Positions"
        columns={columns}
        rows={rows}
        rowKey={(r) => r.id}
        initialSort={{ key: "qty", dir: "desc" }}
        exportCsv="positions"
        onExportCsv={onExportCsv}
      />,
    );
    await userEvent.click(screen.getByRole("button", { name: "Export CSV" }));
    expect(onExportCsv).toHaveBeenCalledTimes(1);
    expect(onExportCsv.mock.calls[0]?.[0].map((r: Row) => r.sym)).toEqual(["AAPL", "MSFT", "VOD"]);
  });
});
