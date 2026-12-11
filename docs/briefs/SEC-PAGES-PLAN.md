# Security pages plan

Draft v0.1, 10 Dec 2026. Design only. Covers `SEC <ticker> <action>` pages on a fully free data setup.

Briefs written so far

- [SEC-DES.md](SEC-DES.md) description
- [SEC-GP.md](SEC-GP.md) price graph
- [SEC-PRICE.md](SEC-PRICE.md) prices, evolved from today's typed-in close form
- [SEC-FA.md](SEC-FA.md) US fundamentals and filings from SEC EDGAR

## What the free data actually gives

Checked against Twelve Data's own docs on 10 Dec 2026. The free Basic plan is US listings, FX and crypto, 8 credits a minute, 800 a day, and not licensed for commercial use.

| Twelve Data endpoint | Credits | Free plan | Use here |
|---|---|---|---|
| `/quote` | 1 a symbol | Yes | Live price, day range, volume, average volume, 52-week high and low |
| `/time_series` | 1 a symbol, up to 5,000 bars | Yes | Full daily history in one call, intraday bars |
| `/eod` | 1 a symbol | Yes | Daily close snapshot |
| `/exchange_rate`, FX time series | 1 a pair | Yes | GBP views |
| `/logo` | 1 a symbol | Yes | DES header, cached a month |
| `/market_state` | 1 a request | Yes | Open or closed, could replace parts of `core/calendar` |
| Technical indicators (`/rsi`, `/macd` and others) | 1 a symbol | Yes | Not needed, computed in the browser from cached bars |
| `/time_series/cross` | 5 a symbol | Yes | Avoided, GBP conversion is done in the browser |
| `/profile` | 10 | Grow | Not available |
| `/earnings`, `/dividends`, `/splits` | 20 each | Grow | Not available |
| `/statistics` | 50 | Pro | Not available |
| Income statement, balance sheet, cash flow | 100 each | Pro | Not available, EDGAR instead |
| Analyst ratings, price targets, estimates | 20 to 200 | Ultra | Not available |
| Insider transactions, institutional holders | 200 to 1,500 | Pro or Ultra | Not available (EDGAR filings list shows Forms 4 for free) |

SEC EDGAR adds US company fundamentals and filings at no cost, with no key and no credit limit beyond 10 requests a second. That is why FA is in the plan.

## Budget design

The rule is that browsing tickers must never starve the live prices of the fund's holdings.

1. One shared pool, split into lanes. Of the 760 usable credits a day (95% of 800), live quote polling gets 70%, on-demand page loads (DES logo, GP history, intraday) get 25%, and 5% is kept back for the daily close snapshot. The freshness formula in doc 05 changes from 80% to 70% of the daily limit.
2. The minute limit is the real squeeze at 8 credits. A page load waits for the next free slot rather than failing, and shows "waiting for provider" with a countdown. User page loads go ahead of background polling within a minute.
3. Cache everything that does not change during the day. Daily history is fetched once per ticker per day for 1 credit and serves every range. Logos are cached a month. Fundamentals come from EDGAR and cost nothing.
4. Bundle with Twelve Data's `/batch` endpoint when a page needs more than one thing (for example quote plus logo), so it is one round trip. Credits are the same.
5. The status bar shows credits left today, as now.

Rough cost of a busy day for a small team

| Activity | Credits |
|---|---|
| Live quotes for about 20 held US names through the session | about 530 (as the doc 05 formula allows) |
| 40 distinct tickers opened in DES and GP for the first time that day (history plus logo) | about 80 |
| 10 intraday charts watched for 30 minutes each | about 60 |
| Daily close snapshot and GBP/USD history | about 25 |
| Total | about 695 of 760 |

So the plan fits, but intraday charts are the one thing that can run the day down. That is why intraday is optional in GP.

## Other actions, ranked

Ranked by usefulness to a small fund team against cost on the free setup. All follow `SEC <ticker> <ACTION>`.

| Rank | Action | What it shows | Free data | Credits |
|---|---|---|---|---|
| 1 | DES | Description, quote, 52-week range, our position | Yes | ~0 to 2 |
| 2 | GP | Price graph with our trades marked | Yes | ~1 a day per ticker |
| 3 | FA | Fundamentals and valuation ratios, US | Yes, EDGAR | 0 |
| 4 | PRICE (alias HP) | Quote and close history, typed-in closes for London | Yes | ~0 |
| 5 | PERF | Returns table (1D, 1W, 1M, YTD, 1Y, 3Y, 5Y), volatility, max drawdown, beta against SPY | Yes, from cached bars | 0 extra once GP has loaded, 1 for SPY a day |
| 6 | NOTE | The team's own research notes and thesis for the ticker, dated and signed | Own table | 0 |
| 7 | FIL | SEC filings list with links, including insider Forms 4 | Yes, EDGAR | 0 |
| 8 | COMP | Price performance against an index ETF and up to four chosen peers, rebased to 100 | Yes | 1 a peer a day |
| 9 | TECH | Moving averages, RSI and MACD on the GP chart | Yes, computed in the browser | 0 |
| 10 | ALRT | Price alerts (above, below, % move) shown in the terminal | Yes, piggybacks on the quote poll | 0 |
| 11 | PEER | Fundamentals of companies in the same SIC industry side by side, using EDGAR frames | Yes, EDGAR | 0 |
| 12 | DVD | Dividend history | Partial (EDGAR dividends declared per year), full data needs a paid provider | 0 |
| 13 | ERN | Earnings dates, EPS against estimate | Past dates only from EDGAR filing dates, estimates need a paid provider | 0 |
| 14 | ANR | Analyst ratings and price targets | No, paid only | |
| 15 | OWN | Institutional and fund holders | No, paid only (13F parsing from EDGAR is possible but heavy) | |

I'd build ranks 1 to 4 first, then PERF and NOTE, which are cheap and high value. DVD, ERN, ANR and OWN wait for a paid provider.

## Cross-cutting changes the pages need

- Ticker resolution falls back to `security_directory` read only, so any of the 12,900 US tickers can be looked at without becoming a security. Promotion stays on first trade.
- Market data and fundamentals are keyed by listing (`XNAS:NVDA`), not by security ID, so browsing writes nothing to D1.
- The Twelve Data adapter keeps the extra `/quote` fields (open, high, low, volume, average volume, 52-week block) and gains `history`, `logo` and `batch`. The provider interface in `core/market/providers/types.ts` gets matching optional functions, so a paid provider can fill them later.
- A second provider file for EDGAR, `core/market/providers/sec.ts`, for fundamentals only. The weekly directory import also pulls SEC's ticker to CIK file.
- A new R2 bucket `market-cache` for daily bars, logos and fundamentals summaries.
- A shared chart component in `/shared`, coloured only from the theme config.
- `SEC <ticker>` with no action opens DES.

## What a paid provider would add later

| Provider | Roughly | Adds |
|---|---|---|
| EODHD all-in-one | about $100 a month | London, Hong Kong and China prices, global fundamentals, dividends, splits, earnings calendar, some analyst data |
| FMP Premium or Ultimate | about $49 to $99 a month | Analyst ratings and targets, estimates, earnings calendar, transcripts. Premium is US, UK and Canada only |
| Twelve Data Grow or Pro | Grow upwards, Pro about $229 | London end of day on Grow, profile, dividends and earnings on Grow, statements and statistics on Pro |

Prices are from earlier notes and not rechecked today. Hong Kong and China coverage is still unconfirmed for all three. Because every page reads through the provider interface, adding one is a new provider file plus a deploy, and DVD, ERN, ANR and non-US FA would light up without changing the pages.

## Recommended build order

1. Plumbing. Directory fallback in the resolver, listing keys, richer `/quote`, R2 bucket, `/batch` and the budget lanes. Small, and everything else depends on it.
2. DES. Quick win that makes every ticker useful on day one, without the EDGAR block at first.
3. GP, daily ranges only, with the shared chart component and trade markers.
4. PRICE evolved, reusing GP's history.
5. EDGAR spike on AAPL, MSFT and JPM to confirm it fits the Worker's CPU limit, then FA, FIL and the EDGAR block on DES.
6. PERF and NOTE.
7. GP intraday (1D and 5D), COMP and TECH.

When it comes to code, each step is planned here and built with Sonnet subagents as the project rule asks.

## Decisions for Jayden

1. Agree the build order above, or move FA earlier since you asked for it.
2. Contact email for the SEC User-Agent (sent only to SEC from the server).
3. Browsing a ticker never adds it to `securities` (recommended), or adds it on first view.
4. R2 for cached history and fundamentals (recommended), or D1 only.
5. Intraday charts in the first build of GP, or later (recommended later, they are the main credit cost).
6. Credit split of 70% live quotes, 25% pages, 5% snapshot.
7. Whether to keep the HP alias and admin overrides of provider closes on PRICE.
