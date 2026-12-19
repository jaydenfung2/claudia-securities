CREATE TABLE IF NOT EXISTS attr_benchmarks (
  bench_id TEXT PRIMARY KEY,
  name TEXT NOT NULL UNIQUE COLLATE NOCASE,
  components_json TEXT NOT NULL,
  sector_map_json TEXT NOT NULL DEFAULT '{}',
  created_by TEXT NOT NULL REFERENCES users (user_id),
  created_at TEXT NOT NULL DEFAULT (strftime('%Y-%m-%dT%H:%M:%fZ', 'now')),
  version INTEGER NOT NULL DEFAULT 1
);
