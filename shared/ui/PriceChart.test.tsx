// @vitest-environment jsdom
import { fireEvent, render, screen } from "@testing-library/react";
import { describe, expect, it } from "vitest";
import { dateTicks, niceTicks, PriceChart } from "./PriceChart";

const pts = (n: number) =>
  Array.from({ length: n }, (_, i) => ({ date: `2024-01-${String(i + 1).padStart(2, "0")}`, value: 100 + i }));

describe("PriceChart", () => {
  it("renders a path for each series", () => {
    render(
      <PriceChart
        ariaLabel="Test chart"
        series={[
          { label: "A", points: pts(10), tone: "primary" },
          { label: "B", points: pts(10), tone: "muted", dashed: true },
        ]}
      />,
    );
    expect(screen.getByRole("img", { name: "Test chart" })).toBeTruthy();
    const lines = screen.getAllByTestId("pc-line");
    expect(lines).toHaveLength(2);
    expect(lines[0]?.getAttribute("d")).toMatch(/^M/);
    expect(lines[1]?.getAttribute("class")).toContain("pc__line--dashed");
  });

  it("draws volume bars and one triangle per marker", () => {
    render(
      <PriceChart
        ariaLabel="c"
        series={[{ label: "A", points: pts(5), tone: "primary" }]}
        volume={pts(5).map((p) => ({ date: p.date, value: 1000 }))}
        markers={[
          { date: "2024-01-02", value: 101, kind: "buy", label: "Buy 10" },
          { date: "2024-01-04", value: 103, kind: "sell", label: "Sell 5" },
        ]}
      />,
    );
    const markers = screen.getAllByTestId("pc-marker");
    expect(markers).toHaveLength(2);
    expect(markers[0]?.getAttribute("class")).toContain("pc__marker--buy");
    expect(markers[1]?.getAttribute("class")).toContain("pc__marker--sell");
    expect(screen.getByTestId("pc-volume").children).toHaveLength(5);
  });

  it("shows an empty state for no data", () => {
    render(<PriceChart ariaLabel="c" series={[{ label: "A", points: [], tone: "primary" }]} />);
    expect(screen.getByText(/no price data/i)).toBeTruthy();
    render(<PriceChart ariaLabel="d" series={[]} />);
  });

  it("moves the crosshair with the keyboard and shows a readout", () => {
    const { container } = render(<PriceChart ariaLabel="c" series={[{ label: "A", points: pts(5), tone: "primary" }]} />);
    const box = container.querySelector(".pc") as HTMLElement;
    expect(screen.queryByRole("status")).toBeNull();
    fireEvent.keyDown(box, { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toContain("2024-01-05");
    fireEvent.keyDown(box, { key: "ArrowLeft" });
    expect(screen.getByRole("status").textContent).toContain("2024-01-04");
    fireEvent.keyDown(box, { key: "Escape" });
    expect(screen.queryByRole("status")).toBeNull();
  });

  it("copes with a single point and flat values", () => {
    render(<PriceChart ariaLabel="c" series={[{ label: "A", points: [{ date: "2024-01-01", value: 5 }], tone: "secondary" }]} />);
    expect(screen.getAllByTestId("pc-line")).toHaveLength(1);
  });

  it("renders bands, horizontal target lines, and log scale", () => {
    const p = pts(5);
    render(
      <PriceChart
        ariaLabel="advanced"
        logScale
        series={[{ label: "A", points: p, tone: "primary" }]}
        bands={[
          {
            label: "BB",
            upper: p.map((x) => ({ date: x.date, value: x.value + 5 })),
            lower: p.map((x) => ({ date: x.date, value: x.value - 5 })),
          },
        ]}
        horizontalLines={[{ value: 120, label: "Target", tone: "up" }]}
      />,
    );
    expect(screen.getAllByTestId("pc-band")).toHaveLength(1);
    expect(screen.getByTestId("pc-hline").textContent).toContain("Target");
  });
});

describe("axis helpers", () => {
  it("gives round value ticks", () => {
    expect(niceTicks(0, 100)).toEqual([0, 25, 50, 75, 100]);
    expect(niceTicks(98, 112).length).toBeGreaterThanOrEqual(3);
  });
  it("picks day, month and year labels by span", () => {
    const d = (s: string) => Date.parse(`${s}T00:00:00Z`);
    expect(dateTicks(d("2024-01-01"), d("2024-01-10"))[1]?.label).toBe("2 Jan");
    expect(dateTicks(d("2024-01-01"), d("2024-07-01")).some((x) => x.label === "Apr")).toBe(true);
    const years = dateTicks(d("2000-01-01"), d("2024-01-01")).map((x) => x.label);
    expect(years.length).toBeLessThanOrEqual(8);
    expect(years.every((l) => /^\d{4}$/.test(l))).toBe(true);
  });
});
