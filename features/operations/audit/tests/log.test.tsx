import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { OpenCommandContext } from "@shared/ui";
import { mockFetch, signIn } from "@shared/testing/mockFetch";
import Log from "../pages/Log";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AUDIT Log detail modal", () => {
  it("opens a modal dialog with item context and diff on row click, and closes on Escape or Close", async () => {
    signIn("view");
    mockFetch([
      [
        "GET /api/audit",
        {
          entries: [
            {
              auditId: 42,
              at: "2026-12-10T14:30:00Z",
              userId: "u_pm",
              userInitials: "JF",
              feature: "trade",
              action: "approve",
              tableName: "trades",
              recordId: "trd_42",
              before: JSON.stringify({
                symbol: "NVDA",
                exchange: "XNAS",
                side: "buy",
                quantity: "25",
                price: "140",
                currency: "USD",
                status: "proposed",
                note: "Earnings thesis",
              }),
              after: JSON.stringify({
                symbol: "NVDA",
                exchange: "XNAS",
                side: "buy",
                quantity: "25",
                price: "140",
                currency: "USD",
                status: "booked",
                approvedBy: "JF",
                note: "Earnings thesis",
              }),
              requestId: "req_42",
            },
          ],
        },
      ],
    ]);
    const openCmd = vi.fn();
    render(
      <OpenCommandContext.Provider value={openCmd}>
        <Log ticker={null} subpage="" options={{}} />
      </OpenCommandContext.Provider>,
    );

    const row = await screen.findByText("#42");
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(row);
    const dialog = await screen.findByRole("dialog");
    expect(within(dialog).getByText(/Audit #42/)).toBeTruthy();
    expect(within(dialog).getByText("Earnings thesis")).toBeTruthy();
    expect(within(dialog).getByText(/status: proposed -> booked/i)).toBeTruthy();
    expect(within(dialog).getByText("NVDA")).toBeTruthy();

    await userEvent.click(within(dialog).getByRole("button", { name: /SEC NVDA/i }));
    expect(openCmd).toHaveBeenCalledWith("SEC", { ticker: "NVDA", mode: "tab" });

    await userEvent.keyboard("{Escape}");
    expect(screen.queryByRole("dialog")).toBeNull();

    await userEvent.click(screen.getByText("#42"));
    const reopened = await screen.findByRole("dialog");
    await userEvent.click(within(reopened).getByRole("button", { name: "Close" }));
    expect(screen.queryByRole("dialog")).toBeNull();
  });
});
