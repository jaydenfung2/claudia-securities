import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen } from "@testing-library/react";
import { App } from "./App";

vi.mock("./auth/AuthGate", () => ({ AuthGate: ({ children }: { children: unknown }) => <>{children as never}</> }));
vi.mock("./Terminal", () => ({ Terminal: () => <div>terminal</div> }));
vi.mock("./version/VersionWatcher", () => ({ VersionWatcher: () => null }));

const NOTICE = /The terminal now runs in the Claudia Securities app/;

afterEach(() => {
  cleanup();
  vi.unstubAllEnvs();
  delete window.__CLAUDIA_APP__;
});

describe("retired website", () => {
  it("shows the notice, not the terminal, in a browser outside local development", () => {
    vi.stubEnv("DEV", false);
    render(<App />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
    expect(screen.getByText(/Install the latest app/)).toBeTruthy();
    expect(screen.queryByText("terminal")).toBeNull();
  });

  it("shows the notice when the app is open but not bundled", () => {
    vi.stubEnv("DEV", false);
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "macos" };
    render(<App />);
    expect(screen.getByText(NOTICE)).toBeTruthy();
  });

  it("renders the terminal in the bundled app", () => {
    vi.stubEnv("DEV", false);
    window.__CLAUDIA_APP__ = { version: "1.0.0", platform: "macos", bundled: true };
    render(<App />);
    expect(screen.getByText("terminal")).toBeTruthy();
    expect(screen.queryByText(NOTICE)).toBeNull();
  });

  it("renders the terminal in local development", () => {
    vi.stubEnv("DEV", true);
    render(<App />);
    expect(screen.getByText("terminal")).toBeTruthy();
  });
});
