import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, fireEvent, render, screen } from "@testing-library/react";
import { useAuthStore } from "./auth/authStore";
import { StatusLine } from "./StatusLine";

const user = { userId: "u1", email: "a@b.c", username: "ab", initials: "AB", role: "trade" as const };

afterEach(() => {
  delete window.__CLAUDIA_APP__;
  cleanup();
});

describe("StatusLine user menu", () => {
  it("shows email, role and Sign out, and navigates to the logout URL", () => {
    useAuthStore.setState({ phase: "ok", user, devFallback: false });
    const navigate = vi.fn();
    render(<StatusLine navigate={navigate} />);
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "AB" }));
    expect(screen.getByText("a@b.c")).toBeTruthy();
    fireEvent.click(screen.getByRole("menuitem", { name: "Sign out" }));
    expect(navigate).toHaveBeenCalledWith("/cdn-cgi/access/logout");
  });

  it("closes on Escape and on an outside click", () => {
    useAuthStore.setState({ phase: "ok", user, devFallback: false });
    render(<StatusLine navigate={vi.fn()} />);
    fireEvent.click(screen.getByRole("button", { name: "AB" }));
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("menu")).toBeNull();
    fireEvent.click(screen.getByRole("button", { name: "AB" }));
    fireEvent.mouseDown(document.body);
    expect(screen.queryByRole("menu")).toBeNull();
  });

  it("shows version badge and opens branch diff popover", () => {
    useAuthStore.setState({ phase: "ok", user, devFallback: false });
    render(<StatusLine navigate={vi.fn()} />);
    const verBtn = screen.getByRole("button", { name: /EXP v/ });
    expect(verBtn).toBeTruthy();
    fireEvent.click(verBtn);
    const dlg = screen.getByRole("dialog", { name: "Version and branch status" });
    expect(dlg.textContent).toContain("Not in main yet (1)");
    expect(dlg.textContent).toContain("feat: sample experimental commit");
    expect(dlg.textContent).not.toContain("Latest in main");
    fireEvent.keyDown(document, { key: "Escape" });
    expect(screen.queryByRole("dialog", { name: "Version and branch status" })).toBeNull();
  });

  it("shows plain main version badge when desktop appInfo marks build as non-experimental", () => {
    window.__CLAUDIA_APP__ = { version: "4.2.1", platform: "windows", bundled: true, experimental: false };
    useAuthStore.setState({ phase: "ok", user, devFallback: false });
    render(<StatusLine navigate={vi.fn()} />);
    const verBtn = screen.getByRole("button", { name: "v4.2.1" });
    expect(verBtn).toBeTruthy();
    expect(screen.queryByRole("button", { name: /EXP v/ })).toBeNull();
    fireEvent.click(verBtn);
    const dlg = screen.getByRole("dialog", { name: "Version and branch status" });
    expect(dlg.textContent).toContain("Main");
    expect(dlg.textContent).not.toContain("Experimental");
  });
});
