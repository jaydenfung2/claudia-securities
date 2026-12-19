-- Feature CAL: shared team custom calendar events.
CREATE TABLE IF NOT EXISTS cal_events (
  event_id   TEXT PRIMARY KEY,
  title      TEXT NOT NULL,
  event_date TEXT NOT NULL,
  time_uk    TEXT,
  category   TEXT NOT NULL CHECK (category IN ('macro','earnings','dividend','corp_action','catalyst','custom')),
  impact     TEXT NOT NULL CHECK (impact IN ('high','medium','low')),
  symbol     TEXT,
  note       TEXT,
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version    INTEGER NOT NULL DEFAULT 1
);
