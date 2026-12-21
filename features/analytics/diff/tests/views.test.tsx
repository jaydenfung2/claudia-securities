import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { afterEach, expect, it, vi } from "vitest";
import { OpenCommandContext } from "@shared/ui";
import Valuations from "../../vals/pages/Valuations";
import Compare from "../pages/Compare";

vi.mock("../../thesis/useLivePrice", () => ({
  useLivePrices: () => ({ ABC: { price: 100, currency: "USD" } }),
}));

vi.mock("@shared/api", async (original) => {
  const memo = {
    memoId: "a", symbol: "ABC", targetPrice: 99, stance: "long", conviction: 3, createdBy: "Jane", version: 1,
    createdAt: "2026-01-01T00:00:00Z", snapshot: { price: 80, currency: "USD", capturedAt: "2026-01-01T00:00:00Z" },
  };
  const memos = [memo, { ...memo, memoId: "b", createdAt: "2026-01-02T00:00:00Z", targetPrice: 125 }];
  return { ...await original<typeof import("@shared/api")>(), useApi: () => ({ data: { memos } }) };
});

afterEach(cleanup);

it("shows only the newest target and passes the symbol to DIFF", async () => {
  const open = vi.fn();
  render(<OpenCommandContext.Provider value={open}>
    <Valuations ticker={null} subpage="" options={{}} />
  </OpenCommandContext.Provider>);
  expect(screen.getByText("USD 125.00")).toBeTruthy();
  expect(screen.queryByText("USD 99.00")).toBeNull();
  await userEvent.click(screen.getByText("Compare"));
  expect(open).toHaveBeenCalledWith("DIFF", { ticker: "ABC" });
});

it("keeps the target difference and hides unchanged fields on request", async () => {
  render(<Compare ticker="ABC" subpage="" options={{}} />);
  expect(screen.getByText("+25.0%")).toBeTruthy();
  expect(screen.getByText("Conviction")).toBeTruthy();
  await userEvent.click(screen.getByLabelText("Changes only"));
  expect(screen.queryByText("Conviction")).toBeNull();
  expect(screen.getByText("USD 99.00")).toBeTruthy();
  expect(screen.getByText("USD 125.00")).toBeTruthy();
});
