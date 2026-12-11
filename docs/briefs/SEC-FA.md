# SEC FA feature brief

Draft v0.1, 10 Dec 2026. Design only, not agreed yet. Added after Jayden asked for US fundamentals through SEC EDGAR.

## Summary

| | |
|---|---|
| Command | SEC, sub-page FA |
| Aliases | none |
| Name | Financial analysis (US fundamentals from SEC filings) |
| Group | reference |
| Owner | @jaydenfung2 |
| Minimum role | view |
| Status | idea |

## What it is for

Gives every US-listed company a free set of fundamentals, taken straight from what it files with the SEC. Used to check revenue and earnings trends, balance sheet strength and cash generation, and to put the live price against them as simple valuation ratios. It replaces the Twelve Data endpoints that need paid plans (`/statistics` on Pro, statements on Pro at 100 credits each) for US names, and costs no Twelve Data credits at all.

## Where the data comes from

SEC EDGAR publishes every filer's XBRL financial data as JSON at `data.sec.gov`. It is free, needs no key, is public domain, and updates within about a minute of a filing being accepted. It has no CORS, so only the Worker can call it, which matches the rule that the browser never calls outside services.

| EDGAR endpoint | Gives | Used for |
|---|---|---|
| `www.sec.gov/files/company_tickers_exchange.json` | Ticker to CIK (SEC company number) for every US filer | Linking a directory ticker to its filings, imported weekly with the Nasdaq files |
| `data.sec.gov/submissions/CIK##########.json` | Name, SIC industry, fiscal year end, list of recent filings | DES company block, FIL page, and knowing when a new 10-K or 10-Q has landed |
| `data.sec.gov/api/xbrl/companyconcept/CIK##########/<taxonomy>/<tag>.json` | Every reported value of one line item, with period, form and filing date | The statements in FA, one call per line item |
| `data.sec.gov/api/xbrl/frames/us-gaap/<tag>/USD/CY####.json` | One line item for every company for one period | Peer comparison (later, see the summary) |

SEC's fair access rules allow up to 10 requests a second and ask every automated caller to send a User-Agent naming the organisation and a contact email. The Worker sends one fixed User-Agent from a secret, so the address is set once.

## Command line

| Part | Rule |
|---|---|
| Ticker | required, US filers only |
| Default page | Annual summary of the last 5 fiscal years plus valuation ratios at today's price |

| Sub-page | Shows |
|---|---|
| FA | Summary, with the statement chosen by option |
| FIL | List of recent filings (10-K, 10-Q, 8-K and others) with links to the SEC documents |

| Option | Values | Default |
|---|---|---|
| view | SUM, IS, BS, CF, RATIO | SUM |
| period | A (annual), Q (quarterly) | A |
| years | 5, 10 | 5 |

Examples

```
SEC NVDA FA
SEC NVDA FA view=IS period=Q
SEC NVDA FA view=BS years=10
SEC NVDA FA view=RATIO
SEC NVDA FIL
```

## Line items

Each line is a short fallback list of standard us-gaap tags, because companies pick different tags for the same thing. The first tag with data wins, and the tag used is shown on hover.

| Line | Tags tried in order |
|---|---|
| Revenue | `Revenues`, `RevenueFromContractWithCustomerExcludingAssessedTax`, `SalesRevenueNet` |
| Gross profit | `GrossProfit` |
| Operating income | `OperatingIncomeLoss` |
| Net income | `NetIncomeLoss` |
| Diluted EPS | `EarningsPerShareDiluted` |
| Diluted shares | `WeightedAverageNumberOfDilutedSharesOutstanding` |
| Cash | `CashAndCashEquivalentsAtCarryingValue` |
| Total assets | `Assets` |
| Total liabilities | `Liabilities` |
| Shareholders' equity | `StockholdersEquity` |
| Long-term debt | `LongTermDebtNoncurrent`, `LongTermDebt` |
| Operating cash flow | `NetCashProvidedByUsedInOperatingActivities` |
| Capex | `PaymentsToAcquirePropertyPlantAndEquipment` |
| Dividends per share | `CommonStockDividendsPerShareDeclared` |
| Shares outstanding | `dei:EntityCommonStockSharesOutstanding` |

About 15 to 20 lines in total, so the first load of a company is about 20 EDGAR calls. That fits inside the free Workers plan's 50 outside calls per request.

## Data

| Reads | From |
|---|---|
| CIK for a ticker | `security_directory.cik` (new column, filled by the weekly import) |
| Fundamentals summary | `/api/fundamentals/:listing` (new) |
| Filings list | `/api/fundamentals/:listing/filings` (new) |
| Live price for ratios | shared price store |

No D1 writes apart from the new `cik` column, filled by the importer. No own tables.

| Outside data | Route | Refresh | Twelve Data credits |
|---|---|---|---|
| EDGAR submissions | `/api/fundamentals/:listing/filings` | Cached 1 day | 0 |
| EDGAR company concept, about 20 calls | `/api/fundamentals/:listing` | Rebuilt only when submissions show a 10-K or 10-Q newer than the cached copy, otherwise served from R2 | 0 |

### Caching

The Worker turns the EDGAR answers into one compact summary per company (a few KB) and stores it in R2 as `fundamentals/XNAS/NVDA.json`, with the accession number of the latest filing it used. Each open checks the cached summary first. Once a day, at most, it checks submissions for a newer filing and only then rebuilds. A company files four times a year, so almost every open is a free R2 read.

### Risk to test first

The free Workers plan allows 10 ms of CPU per request. Each company concept file is small, so this should fit, but the submissions file of a large company can be around 1 MB. The first build step is a short spike on a few big names (AAPL, MSFT, JPM). If it does not fit, the rebuild moves to a small Python job (doc 08) that reads the same endpoints and writes the summaries to R2, and the Worker only serves them.

## Calculations

The summary is built in the Worker, ratios in the browser.

- Picking the right value. Keep facts from 10-K and 10-Q only, one value per period, the most recently filed one when a figure was restated.
- Quarterly flows. A 10-Q reports quarters 1 to 3. The fourth quarter of revenue, income and cash flow is the full year minus the first nine months. Balance sheet items need no derivation.
- Trailing twelve months (TTM). Sum of the last four quarters, or the last full year when quarters are missing.
- Ratios at today's price. Market cap (price times shares outstanding), P/E on TTM diluted EPS, price to book, EV to sales with EV as market cap plus debt minus cash, dividend yield on TTM dividends, free cash flow yield (operating cash flow minus capex, over market cap).
- Margins and growth. Gross, operating and net margin, year on year growth for revenue and EPS.

## Screens

- SUM. A compact table, fiscal years across the top (newest on the right), lines down the side, with a TTM column. A small sparkline for revenue and EPS. Valuation ratios in a strip above the table, at today's price, with the price's age.
- IS, BS and CF. The same table layout with all the lines for that statement. Numbers in millions with one decimal, EPS and per-share values in full.
- RATIO. Margins, growth, returns (return on equity and assets), leverage (debt to equity), and the valuation ratios over time using each year-end price from the cached daily bars.
- FIL. Table of form, filing date, period, description, and a link to the document on sec.gov. Filter chips for 10-K, 10-Q, 8-K, and Forms 3, 4 and 5 (insider dealing).

Each value has its period end and filing date on hover. The status bar shows "SEC filings, latest 10-Q filed 20 Nov 2026".

## Edge cases

- Foreign companies filing 20-F or 40-F (for example ADRs) use IFRS tags or file once a year. The first version reads `ifrs-full` as a fallback for the main lines and shows "Annual only" when there are no quarters.
- ETFs, funds and SPACs have no useful statements. FA shows "No company financials for this security" and still offers FIL.
- Banks and insurers have no gross profit and different revenue tags. Missing lines are left blank, never guessed.
- A ticker the SEC ticker file does not know (some preferreds, warrants, units) shows "No SEC filer found for this ticker".
- Non-US securities. FA shows "US filers only for now" and names the paid providers in the summary.
- EDGAR down or slow. Serve the cached summary with its age, otherwise one line saying the SEC could not be reached.

## Out of scope

Analyst estimates and consensus, segment data, guidance, transcripts, full 13F institutional ownership. Anything outside the US.

## Open questions

1. Which contact name and email should go in the User-Agent that SEC asks for. It is sent to SEC only, from the Worker, never shown in the app.
2. Annual or quarterly as the default view.
3. Is "FA" fine as the sub-page name, and "FIL" for filings (avoiding CF, which here means cash flow).
