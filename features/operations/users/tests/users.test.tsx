import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor, within } from "@testing-library/react";
import userEvent from "@testing-library/user-event";
import { mockFetch, signIn, type Call } from "@shared/testing/mockFetch";
import manifest from "../manifest";
import Users from "../pages/Users";

const user = (o: Record<string, unknown> = {}) => ({
  userId: "u2", email: "sam@example.com", username: "sam", initials: "SM", role: "trade", active: true,
  createdAt: "2026-12-01T09:00:00Z", version: 1, ...o,
});
const me = user({ userId: "u1", email: "a@b.c", username: "alex", initials: "AB", role: "admin" });

beforeEach(() => signIn("admin"));
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("USERS", () => {
  it("declares the brief", () => {
    expect(manifest.command).toBe("USERS");
    expect(manifest.minRole).toBe("admin");
    expect(manifest.reads).toEqual(["users"]);
    expect(manifest.writes).toEqual(["users"]);
    expect(Object.keys(manifest.subpages)).toEqual([""]);
  });

  it("lists people and disables controls on your own row", async () => {
    mockFetch([["GET /api/users", { users: [me, user(), user({ userId: "u3", username: "gone", active: false })] }]]);
    render(<Users />);
    const table = await screen.findByRole("table", { name: "Users" });
    expect(within(table).getAllByText("sam@example.com").length).toBeGreaterThan(0);
    expect((screen.getByLabelText("Role for alex") as HTMLSelectElement).disabled).toBe(true);
    expect((screen.getByLabelText("Role for sam") as HTMLSelectElement).disabled).toBe(false);
    const buttons = within(table).getAllByRole("button", { name: /^(Deactivate|Reactivate)$/ });
    expect(buttons.map((b) => b.textContent)).toEqual(["Deactivate", "Deactivate", "Reactivate"]);
    expect((buttons[0] as HTMLButtonElement).disabled).toBe(true);
    expect(screen.getByText(/Cloudflare Access allow list/)).toBeTruthy();
  });

  it("adds a person and reloads the list", async () => {
    let users = [me];
    const { calls } = mockFetch([
      ["POST /api/users", (c: Call) => { const u = user(c.body as Record<string, unknown>); users = [...users, u]; return { status: 201, body: { user: u } }; }],
      ["GET /api/users", () => ({ body: { users } })],
    ]);
    render(<Users />);
    await screen.findByRole("table", { name: "Users" });
    const u = userEvent.setup();
    await u.type(screen.getByLabelText("Email"), "pat@example.com");
    await u.type(screen.getByLabelText("Username"), "pat");
    await u.type(screen.getByLabelText("Initials"), "PT");
    await u.selectOptions(screen.getByLabelText("Role"), "trade");
    await u.click(screen.getByRole("button", { name: "Add person" }));
    await waitFor(() => expect(screen.getByText("Added pat as trade.")).toBeTruthy());
    expect(calls.find((c) => c.method === "POST")?.body).toEqual({ email: "pat@example.com", username: "pat", initials: "PT", role: "trade" });
    await waitFor(() => expect(screen.getByText("pat@example.com")).toBeTruthy());
  });

  it("shows the server error inline", async () => {
    mockFetch([
      ["POST /api/users", () => ({ status: 409, body: { error: { code: "conflict", message: "That email is already a user." } } })],
      ["GET /api/users", { users: [me] }],
    ]);
    render(<Users />);
    await screen.findByRole("table", { name: "Users" });
    await userEvent.click(screen.getByRole("button", { name: "Add person" }));
    expect((await screen.findByRole("alert")).textContent).toBe("That email is already a user.");
  });

  it("deactivates a person with their version", async () => {
    const { calls } = mockFetch([
      ["PATCH /api/users/u2", { body: { user: user({ active: false, version: 2 }) } }],
      ["GET /api/users", { users: [me, user()] }],
    ]);
    render(<Users />);
    await screen.findByRole("table", { name: "Users" });
    await userEvent.click(screen.getAllByRole("button", { name: "Deactivate" })[1] as HTMLElement);
    await waitFor(() => expect(calls.find((c) => c.method === "PATCH")?.body).toEqual({ version: 1, active: false }));
  });
});
