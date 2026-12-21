import { afterEach, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockFetch, signIn } from "@shared/testing/mockFetch";
import Agenda from "../pages/Agenda";
import type { MeetingItem } from "../types";

const item: MeetingItem = {
  id: "meet_1", date: "2026-12-22", title: "Discuss guidance", symbol: "NVDA",
  createdBy: "AG", note: "", status: "suggested", decision: "", decidedBy: null, version: 1,
};

afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

async function open(role: "research" | "trade" | "pm") {
  signIn(role);
  const { calls } = mockFetch([
    ["GET /api/meet", { items: [item, { ...item, id: "meet_2", title: "Previous topic", date: "2026-12-15" }] }],
    ["POST /api/meet", { item }],
    ["PATCH /api/meet/meet_1", { item }],
  ]);
  render(<Agenda options={{ date: item.date }} subpage="" ticker="NVDA" />);
  await screen.findByText(item.title);
  expect(screen.queryByText("Previous topic")).toBeNull();
  return calls;
}

it("shows research users the selected agenda without write controls", async () => {
  await open("research");
  expect(screen.queryByText("Suggest item")).toBeNull();
  expect(screen.queryByText("Record outcome")).toBeNull();
});

it("lets trade users suggest a topic on the chosen date", async () => {
  const calls = await open("trade");
  expect(screen.queryByText("Record outcome")).toBeNull();
  await userEvent.click(screen.getByText("Suggest item"));
  await userEvent.type(screen.getByLabelText("Discussion topic"), "Margin risk");
  await userEvent.click(screen.getByText("Add to agenda"));
  await screen.findByText("Added to the 2026-12-22 agenda.");
  expect(calls.find((c) => c.method === "POST")?.body).toEqual({
    title: "Margin risk", date: item.date, symbol: item.symbol, note: "",
  });
});

it("sends PM referrals to MEET with the reviewed version", async () => {
  const calls = await open("pm");
  await userEvent.click(screen.getByText("Record outcome"));
  await userEvent.selectOptions(screen.getByLabelText("Outcome"), "escalated");
  await userEvent.type(screen.getByLabelText("Rationale"), "Sector limit");
  await userEvent.click(screen.getByText("Save outcome"));
  await screen.findByText("PM outcome recorded.");
  expect(calls.filter((c) => c.method !== "GET")).toEqual([{
    method: "PATCH", path: "/api/meet/meet_1", body: { version: 1, status: "escalated", decision: "Sector limit" },
  }]);
});
