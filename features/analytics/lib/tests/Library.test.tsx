import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockFetch, signIn } from "@shared/testing/mockFetch";
import Library from "../pages/Library";

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

const url = "https://fund.sharepoint.com/:x:/r/example?e=key";
const props = { ticker: "NVDA", subpage: "", options: {} };

it("shows only the active ticker's links and hides write actions for viewers", async () => {
  signIn("view");
  const doc = { url, kind: "model", createdBy: "JF", version: 1, createdAt: "2026-12-01T00:00:00Z" };
  mockFetch([["GET /api/lib", { links: [
    { ...doc, id: "1", title: "Valuation", symbol: "NVDA" },
    { ...doc, id: "2", title: "Other company", symbol: "ASML" },
  ] }]]);
  render(<Library {...props} />);
  expect((await screen.findByRole("button", { name: "Valuation" })).title).toBe(url);
  expect(screen.queryByText("Other company")).toBeNull();
  expect(screen.queryByText("Add link")).toBeNull();
  expect(screen.queryByText("Archive")).toBeNull();
});

it("submits link metadata for the original ticker when linked windows change", async () => {
  signIn("research");
  const { calls } = mockFetch([["GET /api/lib", { links: [] }], ["POST /api/lib", {}]]);
  const user = userEvent.setup();
  const { rerender } = render(<Library {...props} />);
  await user.click(screen.getByText("Add link"));
  await user.type(screen.getByLabelText("Title"), "Valuation");
  const input = screen.getByLabelText("Sharing link");
  await user.type(input, "https://unrelated.example/doc");
  expect(screen.getByText("Save link").hasAttribute("disabled")).toBe(true);
  await user.clear(input);
  await user.type(input, url);
  rerender(<Library {...props} ticker="ASML" />);
  await user.click(screen.getByText("Save link"));
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({ title: "Valuation", symbol: "NVDA", kind: "model", url });
});
