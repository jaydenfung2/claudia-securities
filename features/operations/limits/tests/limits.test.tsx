import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen, waitFor } from "@testing-library/react";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import limitsManifest from "../manifest";
import AllLimits from "../pages/AllLimits";
import ActualLimits from "../pages/ActualLimits";
import HistLimits from "../pages/HistLimits";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

const SAMPLE_LIMITS = [
  {
    limitId: "act_1",
    name: "Actual DD <= 10%",
    metric: "actual_drawdown_pct",
    threshold: 10,
    severity: "breach",
    active: true,
    note: "Drawdown cap",
    createdBy: "PM",
    createdAt: "2026-06-01T00:00:00Z",
    version: 1,
  },
  {
    limitId: "hst_1",
    name: "Hist VaR <= 3%",
    metric: "var_95_pct",
    threshold: 3,
    severity: "warn",
    active: true,
    note: "1D VaR test",
    createdBy: "PM",
    createdAt: "2026-06-01T00:00:00Z",
    version: 1,
  },
];

function setupLimitsFetch(role: "view" | "research" | "pm", limits = SAMPLE_LIMITS) {
  signIn(role);
  return mockFetch([
    ["GET /api/portfolio/p1/positions", []],
    ["GET /api/portfolio/p1/trades", []],
    ["GET /api/portfolio", PORTFOLIO],
    ["GET /api/risk/limits", { limits }],
    ["POST /api/risk/limits", { limit: { ...SAMPLE_LIMITS[0], limitId: "new_1", name: "Min Cash >= 5%" } }],
  ]);
}

describe("LIMITS feature", () => {
  it("registers LIMITS command, LIM alias, and ACTUAL/HIST subpages", () => {
    expect(limitsManifest.command).toBe("LIMITS");
    expect(limitsManifest.aliases).toContain("LIM");
    expect(limitsManifest.group).toBe("operations");
    expect(Object.hasOwn(limitsManifest.subpages, "")).toBe(true);
    expect(Object.hasOwn(limitsManifest.subpages, "ACTUAL")).toBe(true);
    expect(Object.hasOwn(limitsManifest.subpages, "HIST")).toBe(true);
  });

  it("renders separated actual and historical limit sections in AllLimits", async () => {
    setupLimitsFetch("research");
    render(<AllLimits />);
    await screen.findByText(/^Actual Portfolio Limits/);
    expect(screen.getByText(/^Historical & Model Testing Limits/)).toBeTruthy();
    expect(screen.getByText("Actual DD <= 10%")).toBeTruthy();
    expect(screen.getByText("Hist VaR <= 3%")).toBeTruthy();
  });

  it("shows only actual limits in ActualLimits and lets research users create one", async () => {
    const { calls } = setupLimitsFetch("research");
    render(<ActualLimits />);
    await screen.findByText("Actual Portfolio Limits");
    expect(screen.queryByText("Historical & Model Testing Limits")).toBeNull();
    expect(screen.getByText("Actual DD <= 10%")).toBeTruthy();
    expect(screen.queryByText("Hist VaR <= 3%")).toBeNull();

    fireEvent.change(screen.getByLabelText("Actual limit name"), { target: { value: "Min Cash >= 5%" } });
    fireEvent.click(screen.getByRole("button", { name: "Add Actual Limit" }));
    await waitFor(() => {
      expect(calls.some((c) => c.method === "POST" && c.path === "/api/risk/limits")).toBe(true);
    });
  });

  it("shows only historical testing limits and testing metrics in HistLimits", async () => {
    setupLimitsFetch("research");
    render(<HistLimits />);
    await screen.findByText("Historical & Model Testing Limits");
    expect(screen.queryByText("Actual Portfolio Limits")).toBeNull();
    expect(screen.getByText("Hist VaR <= 3%")).toBeTruthy();
    expect(screen.queryByText("Actual DD <= 10%")).toBeNull();

    const select = screen.getByLabelText("Historical metric") as HTMLSelectElement;
    const optionValues = [...select.options].map((o) => o.value);
    expect(optionValues).toEqual(["var_95_pct", "max_drawdown_pct", "days_to_liquidate"]);
  });

  it("renders read-only tables and role notice for view-only users", async () => {
    setupLimitsFetch("view");
    render(<AllLimits />);
    await screen.findByText(/^Actual Portfolio Limits/);
    expect(screen.getByText(/Research role or above/i)).toBeTruthy();
    expect(screen.queryByRole("button", { name: "Add Actual Limit" })).toBeNull();
    expect(screen.queryByRole("button", { name: "Add Historical Limit" })).toBeNull();
  });
});
