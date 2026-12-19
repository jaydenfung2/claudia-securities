# CAL (SCHED) — Event Calendar

Unified desktop event calendar merging:

- Built-in global macro schedule (2025–2027 FOMC, US CPI, NFP, PCE, US GDP, BoE MPC, ECB rate decisions, US 10Y/30Y Treasury auctions)
- Nasdaq earnings calendar around the active month/horizon
- Corporate actions and dividends (`/api/corp/actions`, optional)
- Thesis catalysts (`/api/thesis/catalysts`, optional)
- Linked Polymarket events (`/api/poly/links`, optional, when dated)
- Shared team custom events stored in D1 (`cal_events`, `/api/cal/events`)

Events are automatically scope-tagged as `portfolio` (held positions), `watchlist` (monitored lists), or `market`.

## Commands

- `CAL` — Monday-first monthly calendar grid with scope/category filters and day detail table
- `CAL NVDA` — Filter calendar events for a specific ticker
- `CAL scope=portfolio` — Show portfolio-relevant events
- `CAL AGENDA days=30` — Chronological upcoming agenda with countdown badges and CSV export
- `CAL CUSTOM` — Create, edit (version-checked), and delete team custom events
