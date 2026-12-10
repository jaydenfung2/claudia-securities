export interface TickerSuggestion {
  symbol: string;
  name: string;
}

/**
 * PLACEHOLDER until step 2 adds /api/securities/search.
 * Replace the body with a call to the search endpoint, returning the canonical
 * display symbol or null. Until then no word is a ticker, so a bare unknown
 * word opens search results.
 */
export function lookupTicker(word: string): Promise<string | null> {
  void word;
  return Promise.resolve(null);
}

/**
 * PLACEHOLDER ticker autocomplete. Replace with a debounced (250 ms) call to
 * /api/securities/search. The command bar already debounces and merges the result.
 */
export function suggestTickers(prefix: string): Promise<TickerSuggestion[]> {
  void prefix;
  return Promise.resolve([]);
}
