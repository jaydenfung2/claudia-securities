import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { act, cleanup, fireEvent, render, screen } from "@testing-library/react";
import { AuthGate } from "./AuthGate";
import { useSessionStore } from "@shared/api";
import { useAuthStore } from "./authStore";

function respond(status: number, body: unknown) {
  vi.stubGlobal("fetch", vi.fn(() => Promise.resolve(new Response(JSON.stringify(body), { status }))));
}

const user = { userId: "u1", email: "a@b.c", username: "ab", initials: "AB", role: "trade" };

beforeEach(() => {
  localStorage.clear();
  useAuthStore.setState({ phase: "loading", user: null, devFallback: false });
  useSessionStore.getState().reset();
});
afterEach(() => {
  cleanup();
  vi.unstubAllGlobals();
});

describe("AuthGate", () => {
  it("renders nothing of the terminal while loading", () => {
    vi.stubGlobal("fetch", vi.fn(() => new Promise(() => undefined)));
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(screen.queryByText("terminal")).toBeNull();
    expect(screen.getByRole("status", { name: "Loading" })).toBeTruthy();
  });

  it("renders the terminal and stores the user on 200", async () => {
    respond(200, { user });
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByText("terminal")).toBeTruthy();
    expect(useAuthStore.getState().user).toEqual(user);
    expect(screen.queryByText(/API not running/)).toBeNull();
  });

  it("shows the sign-in line on 401", async () => {
    respond(401, { error: { code: "unauthenticated", message: "no" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByText("Not signed in. Reload to sign in.")).toBeTruthy();
    expect(screen.queryByText("terminal")).toBeNull();
  });

  it("shows the not-set-up line on 403", async () => {
    respond(403, { error: { code: "forbidden", message: "no" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(
      await screen.findByText("Your account is not set up for this terminal. Ask an admin."),
    ).toBeTruthy();
    expect(screen.queryByText("terminal")).toBeNull();
  });

  it("says the server cannot be reached when the network fails and no user is cached", async () => {
    vi.stubEnv("DEV", false);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("Failed to fetch"))));
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByText(/Can't reach the server/)).toBeTruthy();
    expect(screen.getByRole("button", { name: "Retry" })).toBeTruthy();
    vi.unstubAllEnvs();
  });

  it("shows an error with Retry on a server error", async () => {
    respond(500, { error: { code: "internal", message: "boom" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByRole("button", { name: "Retry" })).toBeTruthy();
    expect(screen.queryByText("terminal")).toBeNull();
  });

  it("uses the labelled dev user when the API is down (dev builds only)", async () => {
    expect(import.meta.env.DEV).toBe(true);
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByText("terminal")).toBeTruthy();
    expect(screen.getByText("API not running, using local dev user")).toBeTruthy();
    expect(useAuthStore.getState().user?.role).toBe("admin");
  });

  it("caches the signed-in user, and starts with it when the server cannot be reached", async () => {
    respond(200, { user });
    const first = render(<AuthGate><div>terminal</div></AuthGate>);
    await screen.findByText("terminal");
    expect(JSON.parse(localStorage.getItem("claudia.me") ?? "null")).toEqual(user);
    first.unmount();

    useAuthStore.setState({ phase: "loading", user: null, devFallback: false });
    vi.stubGlobal("fetch", vi.fn(() => Promise.reject(new TypeError("down"))));
    render(<AuthGate><div>terminal</div></AuthGate>);
    expect(await screen.findByText("terminal")).toBeTruthy();
    expect(useAuthStore.getState().user).toEqual(user);
    expect(useAuthStore.getState().devFallback).toBe(false);
  });

  it("does not use the cached user for a 401", async () => {
    localStorage.setItem("claudia.me", JSON.stringify(user));
    respond(401, { error: { code: "unauthenticated", message: "no" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    await screen.findByText("Not signed in. Reload to sign in.");
  });

  it("never falls back for a real 401 even in dev", async () => {
    respond(401, { error: { code: "unauthenticated", message: "no" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    await screen.findByText("Not signed in. Reload to sign in.");
    expect(useAuthStore.getState().devFallback).toBe(false);
  });

  it("gives the not-signed-in screen a Sign in button that reloads", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    respond(401, { error: { code: "unauthenticated", message: "no" } });
    render(<AuthGate><div>terminal</div></AuthGate>);
    fireEvent.click(await screen.findByRole("button", { name: "Sign in" }));
    expect(reload).toHaveBeenCalled();
  });

  it("blocks the terminal with a Sign in dialog when the session ends", async () => {
    const reload = vi.fn();
    vi.stubGlobal("location", { ...window.location, reload });
    respond(200, { user });
    render(<AuthGate><div>terminal</div></AuthGate>);
    await screen.findByText("terminal");
    expect(screen.queryByRole("alertdialog")).toBeNull();
    act(() => useSessionStore.getState().markSignedOut());
    const dialog = screen.getByRole("alertdialog");
    expect(dialog.textContent).toContain("Your session has ended. Sign in again.");
    const btn = screen.getByRole("button", { name: "Sign in" });
    expect(document.activeElement).toBe(btn);
    fireEvent.click(btn);
    expect(reload).toHaveBeenCalled();
  });
});
