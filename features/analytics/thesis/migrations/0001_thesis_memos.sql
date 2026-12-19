-- Feature THESIS: structured investment memos and dated catalyst tracker.
CREATE TABLE IF NOT EXISTS thesis_memos (
  memo_id            TEXT PRIMARY KEY,
  symbol             TEXT NOT NULL,
  stance             TEXT NOT NULL CHECK (stance IN ('long','short','watch','pass')),
  conviction         INTEGER NOT NULL CHECK (conviction BETWEEN 1 AND 5),
  target_price       REAL,
  bull_case          TEXT NOT NULL DEFAULT '',
  base_case          TEXT NOT NULL DEFAULT '',
  bear_case          TEXT NOT NULL DEFAULT '',
  variant_perception TEXT NOT NULL DEFAULT '',
  key_risks          TEXT NOT NULL DEFAULT '',
  kill_criteria      TEXT NOT NULL DEFAULT '',
  snapshot_json      TEXT,
  created_by         TEXT NOT NULL REFERENCES users (user_id),
  created_at         TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version            INTEGER NOT NULL DEFAULT 1
);

CREATE TABLE IF NOT EXISTS thesis_catalysts (
  catalyst_id   TEXT PRIMARY KEY,
  symbol        TEXT NOT NULL,
  title         TEXT NOT NULL,
  expected_date TEXT NOT NULL,
  impact        TEXT NOT NULL CHECK (impact IN ('high','medium','low')),
  status        TEXT NOT NULL CHECK (status IN ('upcoming','hit','missed','cancelled')),
  linked_ref    TEXT,
  note          TEXT,
  created_by    TEXT NOT NULL REFERENCES users (user_id),
  created_at    TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version       INTEGER NOT NULL DEFAULT 1
);
