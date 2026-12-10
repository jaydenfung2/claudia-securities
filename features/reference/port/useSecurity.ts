import { useApi } from "@shared/api";

export interface ResolvedSecurity {
  securityId: string;
  symbol: string;
  exchange: string;
  name: string;
  currency: string;
  active: boolean;
}

/** Resolves a display symbol to its security (the first active match, else the first). */
export function useSecurity(ticker: string) {
  const r = useApi<ResolvedSecurity[]>(`/api/securities/resolve/${encodeURIComponent(ticker)}`);
  const security = r.data ? (r.data.find((s) => s.active) ?? r.data[0] ?? null) : null;
  const unknown = r.error?.status === 404 || (r.data !== null && r.data.length === 0);
  return { security, unknown, loading: r.loading && !r.data, error: unknown ? null : r.error, reload: r.reload };
}
