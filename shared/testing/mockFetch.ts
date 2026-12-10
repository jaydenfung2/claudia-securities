import { vi } from "vitest";
import { useAuthStore } from "@shell/auth/authStore";
import type { Role } from "@shared/feature/defineFeature";
import { clearPortfolioCache } from "@shared/api";

export interface Call {
  method: string;
  path: string;
  body: unknown;
}

type Handler = (call: Call) => { status?: number; body?: unknown } | undefined;

/**
 * Stubs global fetch for page tests. Routes are tried in order: `match` is a string prefix
 * of "METHOD /path?query" or a RegExp tested against it. Unmatched calls answer 404.
 */
export function mockFetch(routes: [string | RegExp, Handler | unknown][]) {
  const calls: Call[] = [];
  const fn = vi.fn((input: RequestInfo | URL, init?: RequestInit) => {
    const method = init?.method ?? "GET";
    const path = String(input);
    const call: Call = { method, path, body: init?.body ? JSON.parse(String(init.body)) : undefined };
    calls.push(call);
    const key = `${method} ${path}`;
    for (const [match, h] of routes) {
      const hit = typeof match === "string" ? key.startsWith(match) : match.test(key);
      if (!hit) continue;
      const out = typeof h === "function" ? (h as Handler)(call) : { body: h };
      const status = out?.status ?? 200;
      return Promise.resolve(new Response(out?.body === undefined ? null : JSON.stringify(out.body), { status }));
    }
    return Promise.resolve(new Response(JSON.stringify({ error: { code: "not_found", message: "Not found." } }), { status: 404 }));
  });
  vi.stubGlobal("fetch", fn);
  return { calls, fn };
}

export const PORTFOLIO = [{ portfolioId: "p1", name: "Main fund", baseCurrency: "GBP" }];

export function signIn(role: Role): void {
  clearPortfolioCache();
  useAuthStore.setState({
    phase: "ok",
    user: { userId: "u1", email: "a@b.c", username: "alex", initials: "AB", role },
    devFallback: false,
  });
}

export function conflict(message = "Someone else changed this. Refresh to see their version") {
  return { status: 409, body: { error: { code: "conflict", message } } };
}
