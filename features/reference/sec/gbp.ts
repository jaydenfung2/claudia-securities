import { useMemo } from "react";
import type { Bar } from "@shared/api";
import { convertBars, useHistory } from "@shared/market";

/** Currencies the browser can show in GBP: USD through FX:GBPUSD history, GBX by 100, GBP as is. */
export const gbpSupported = (currency: string): boolean => currency === "USD" || currency === "GBX" || currency === "GBP";

export interface GbpConverter {
  /** False for currencies we cannot convert. */
  supported: boolean;
  /** True while the FX history is still loading. */
  loading: boolean;
  /** True when a rate was needed and none is available. */
  missingRates: boolean;
  /** OHLC bars in GBP, or null when not possible. */
  bars: (bars: Bar[]) => Bar[] | null;
  /** One price on one date in GBP, or null when no rate applies. */
  value: (price: number, date: string) => number | null;
}

/** GBP conversion for a listing's currency. Only loads the FX history when `enabled` and the currency is USD. */
export function useGbp(currency: string, enabled: boolean): GbpConverter {
  const fx = useHistory(enabled && currency === "USD" ? "FX:GBPUSD" : null);
  const rates = fx.data?.bars ?? null;
  return useMemo<GbpConverter>(() => {
    const supported = gbpSupported(currency);
    const needsFx = currency === "USD";
    return {
      supported,
      loading: enabled && needsFx && fx.loading && rates === null,
      missingRates: enabled && needsFx && rates !== null && rates.length === 0,
      bars: (bars) => {
        if (currency === "GBP") return bars;
        if (currency === "GBX") return bars.map((b) => ({ ...b, open: b.open / 100, high: b.high / 100, low: b.low / 100, close: b.close / 100 }));
        if (needsFx && rates && rates.length > 0) return convertBars(bars, rates, "divide");
        return null;
      },
      value: (price, date) => {
        if (currency === "GBP") return price;
        if (currency === "GBX") return price / 100;
        if (!needsFx || !rates) return null;
        let rate: number | null = null;
        for (const r of rates) {
          if (r.date > date) break;
          rate = r.close;
        }
        return rate ? price / rate : null;
      },
    };
  }, [currency, enabled, fx.loading, rates]);
}
