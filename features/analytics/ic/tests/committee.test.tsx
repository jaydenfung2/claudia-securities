import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
import icManifest from "../manifest";
import Committee from "../pages/Committee";

afterEach(() => {
  cleanup();
  vi.restoreAllMocks();
  vi.unstubAllGlobals();
});

function openReport(limits: unknown) {
  signIn("view");
  const { calls } = mockFetch([
    ["GET /api/portfolio/p1/positions", []],
    ["GET /api/portfolio/p1/trades", []],
    ["GET /api/portfolio", PORTFOLIO],
    ["GET /api/risk/limits", limits],
    ["GET /api/meet", { items: [
      { id: "1", title: "Review leverage", date: "2026-06-15", status: "escalated", decision: "Discuss <cap>" },
      { id: "2", title: "Routine trade", status: "approved" },
    ] }],
  ]);
  render(<Committee />);
  return calls;
}

it("shows open referrals and offers the one-page export without viewer actions", async () => {
  const calls = openReport({ limits: [] });
  await screen.findByText("Review leverage");
  expect(screen.getByText("Download PDF")).toBeTruthy();
  expect(screen.queryByText("Resolve")).toBeNull();
  expect(screen.queryByText("Cancel escalation")).toBeNull();
  expect(screen.queryByText("Routine trade")).toBeNull();
  fireEvent.click(screen.getByText("History"));
  expect(screen.queryByText("Review leverage")).toBeNull();
  expect(calls.every((call) => call.method === "GET")).toBe(true);
});

it("never reports empty limits when the limits service fails and shows concrete error details", async () => {
  openReport(() => ({ status: 503, body: { error: { code: "unavailable", message: "D1 connection refused" } } }));
  await screen.findByText("Committee report unavailable");
  expect(screen.getByText(/D1 connection refused/i)).toBeTruthy();
  expect(screen.queryByText("Download PDF")).toBeNull();
});

it("still renders the committee dashboard when only /api/meet fails", async () => {
  signIn("view");
  mockFetch([
    ["GET /api/portfolio/p1/positions", []],
    ["GET /api/portfolio/p1/trades", []],
    ["GET /api/portfolio", PORTFOLIO],
    ["GET /api/risk/limits", { limits: [] }],
    ["GET /api/meet", () => ({ status: 503, body: { error: { code: "unavailable", message: "Meetings table offline" } } })],
  ]);
  render(<Committee />);
  await screen.findByText("Investment committee report");
  expect(screen.getByText("Download PDF")).toBeTruthy();
  expect(screen.getByText(/PM escalations unavailable/i)).toBeTruthy();
  expect(screen.getByText(/Meetings table offline/i)).toBeTruthy();
});

it("separates Actual Mandate Limits from Historical & Model Testing Limits on Overview", async () => {
  openReport({
    limits: [
      {
        limitId: "act_1",
        name: "Actual DD <= 10%",
        metric: "actual_drawdown_pct",
        threshold: 10,
        severity: "breach",
        active: true,
        note: null,
        createdBy: "PM",
        createdAt: "2026-06-01T00:00:00Z",
        version: 1,
      },
      {
        limitId: "tst_1",
        name: "Hist VaR <= 3%",
        metric: "var_95_pct",
        threshold: 3,
        severity: "warn",
        active: true,
        note: null,
        createdBy: "PM",
        createdAt: "2026-06-01T00:00:00Z",
        version: 1,
      },
    ],
  });
  await screen.findByText("Actual Mandate Limits");
  expect(screen.getByText("Historical & Model Testing Limits")).toBeTruthy();
  expect(screen.getByText("Actual DD <= 10%")).toBeTruthy();
  expect(screen.getByText("Hist VaR <= 3%")).toBeTruthy();
});

it("registers IC OVERVIEW, LIMIT, FACTORS, OPEN, and HISTORY subpages", () => {
  expect(Object.hasOwn(icManifest.subpages, "")).toBe(true);
  expect(Object.hasOwn(icManifest.subpages, "OVERVIEW")).toBe(true);
  expect(Object.hasOwn(icManifest.subpages, "LIMIT")).toBe(true);
  expect(Object.hasOwn(icManifest.subpages, "FACTORS")).toBe(true);
  expect(Object.hasOwn(icManifest.subpages, "OPEN")).toBe(true);
  expect(Object.hasOwn(icManifest.subpages, "HISTORY")).toBe(true);
});

it("keeps IC read-only for limits even for pm users and links to LIMITS", async () => {
  signIn("pm");
  mockFetch([
    ["GET /api/portfolio/p1/positions", []],
    ["GET /api/portfolio/p1/trades", []],
    ["GET /api/portfolio", PORTFOLIO],
    ["GET /api/risk/limits", { limits: [] }],
    ["GET /api/meet", { items: [] }],
  ]);
  render(<Committee />);
  await screen.findByText("Investment committee report");
  fireEvent.click(screen.getByRole("button", { name: "Limit" }));
  expect(screen.getAllByRole("button", { name: /Manage Limits/i }).length).toBeGreaterThan(0);
  expect(screen.queryByRole("button", { name: "Add Actual Limit" })).toBeNull();
  expect(screen.queryByRole("button", { name: "Add Testing Limit" })).toBeNull();
});
