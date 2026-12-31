import { afterEach, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { mockFetch, PORTFOLIO, signIn } from "@shared/testing/mockFetch";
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
