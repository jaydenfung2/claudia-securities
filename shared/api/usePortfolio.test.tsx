import { afterEach, describe, expect, it, vi } from "vitest";
import { cleanup, render, screen, waitFor } from "@testing-library/react";
import { mockFetch, PORTFOLIO } from "@shared/testing/mockFetch";
import { clearPortfolioCache, loadPortfolio, usePortfolio } from "./usePortfolio";
import { errorText } from "./errorText";
import { ApiError } from "./client";

afterEach(() => {
  cleanup();
  clearPortfolioCache();
  vi.unstubAllGlobals();
});

function Show() {
  const { portfolio, error } = usePortfolio();
  return <p>{portfolio ? portfolio.portfolioId : error ? error.message : "loading"}</p>;
}

describe("usePortfolio", () => {
  it("takes the first portfolio and fetches it once", async () => {
    const { calls } = mockFetch([["GET /api/portfolio", [...PORTFOLIO, { portfolioId: "p2", name: "x", baseCurrency: "USD" }]]]);
    render(<><Show /><Show /></>);
    await waitFor(() => expect(screen.getAllByText("p1")).toHaveLength(2));
    expect((await loadPortfolio()).name).toBe("Main fund");
    expect(calls).toHaveLength(1);
  });

  it("does not cache a failure", async () => {
    mockFetch([["GET /api/portfolio", () => ({ status: 500, body: { error: { code: "internal", message: "Boom" } } })]]);
    render(<Show />);
    await waitFor(() => screen.getByText("Boom"));
    mockFetch([["GET /api/portfolio", PORTFOLIO]]);
    expect((await loadPortfolio()).portfolioId).toBe("p1");
  });
});

describe("errorText", () => {
  it("uses the standard conflict line for versioned 409s and the server line otherwise", () => {
    const e = new ApiError(409, "conflict", "Stale");
    expect(errorText(e, { versioned: true })).toBe("Someone else changed this. Refresh to see their version");
    expect(errorText(new ApiError(409, "conflict", "VOD already exists on XLON."))).toBe("VOD already exists on XLON.");
    expect(errorText(new Error("x"))).toBe("Something went wrong.");
  });
});
