import { useApi } from "@shared/api";
import type { SecurityHit } from "@shell/commandBar/tickerLookup";

/** The ticker as a picker value (first active match), or null while it resolves or when it is unknown. */
export function usePresetSecurity(ticker: string | null): SecurityHit | null {
  const { data } = useApi<(SecurityHit & { active?: boolean })[]>(
    ticker ? `/api/securities/resolve/${encodeURIComponent(ticker)}` : null,
  );
  return data?.find((s) => s.active !== false) ?? null;
}
