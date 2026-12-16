-- Feature NEWS: shared team pinned articles, filings and catalyst notes.
CREATE TABLE news_pins (
  pin_id       TEXT PRIMARY KEY,
  ticker       TEXT,
  title        TEXT NOT NULL,
  url          TEXT,
  source       TEXT NOT NULL,
  published_at TEXT,
  sentiment    TEXT NOT NULL DEFAULT 'info' CHECK (sentiment IN ('bull', 'bear', 'catalyst', 'risk', 'info')),
  note         TEXT,
  created_by   TEXT NOT NULL REFERENCES users (user_id),
  created_at   TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version      INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX idx_news_pins_ticker ON news_pins (ticker);
