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

it("exports a read-only committee packet with escaped rationale", async () => {
  const calls = openReport({ limits: [] });
  const create = vi.fn<(file: Blob | MediaSource) => string>().mockReturnValue("blob:report");
  class DownloadUrl extends URL {
    static createObjectURL = create;
    static revokeObjectURL = vi.fn();
  }
  vi.stubGlobal("URL", DownloadUrl);
  const click = vi.spyOn(HTMLAnchorElement.prototype, "click").mockImplementation(() => {});
  await screen.findByText("Review leverage");
  fireEvent.click(screen.getByText("Download printable HTML"));
  expect(click).toHaveBeenCalled();
  const blob = create.mock.calls[0]![0];
  const html = await new Promise((resolve) => {
    const reader = new FileReader();
    reader.onload = () => resolve(reader.result);
    reader.readAsText(blob as Blob);
  });
  expect(html).toContain("Discuss &lt;cap&gt;");
  expect(html).not.toContain("Routine trade");
  expect(calls.every((call) => call.method === "GET")).toBe(true);
});

it("never reports empty limits when the limits service fails", async () => {
  openReport(() => ({ status: 503 }));
  await screen.findByText("Committee report unavailable");
  expect(screen.queryByText("Download printable HTML")).toBeNull();
});
