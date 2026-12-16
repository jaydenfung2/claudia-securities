-- Feature POLY: shared links between Polymarket events/markets and fund tickers or book catalysts.
CREATE TABLE poly_links (
  link_id       TEXT PRIMARY KEY,
  ticker        TEXT,
  event_slug    TEXT NOT NULL,
  event_title   TEXT NOT NULL,
  market_id     TEXT,
  question      TEXT NOT NULL,
  clob_token_id TEXT,
  role          TEXT NOT NULL DEFAULT 'catalyst' CHECK (role IN ('catalyst', 'hedge', 'macro', 'thesis')),
  direction     TEXT NOT NULL DEFAULT 'watch' CHECK (direction IN ('yes', 'no', 'watch')),
  note          TEXT,
  created_by    TEXT NOT NULL REFERENCES users (user_id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version       INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_poly_links_ticker ON poly_links (ticker);
CREATE INDEX idx_poly_links_slug ON poly_links (event_slug);
