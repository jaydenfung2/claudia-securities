-- Feature IDEA: investment idea pipeline with stage funnel, conviction, targets, passed shadow tracking, and soft-archiving.
CREATE TABLE IF NOT EXISTS idea_items (
  idea_id        TEXT PRIMARY KEY,
  symbol         TEXT NOT NULL,
  title          TEXT NOT NULL,
  direction      TEXT NOT NULL CHECK (direction IN ('long','short')),
  stage          TEXT NOT NULL CHECK (stage IN ('sourcing','screen','deep_dive','ic_ready','approved','passed')),
  conviction     INTEGER NOT NULL DEFAULT 3 CHECK (conviction BETWEEN 1 AND 5),
  entry_price    TEXT,
  target_price   TEXT,
  passed_price   TEXT,
  passed_at      TEXT,
  owner_initials TEXT,
  thesis_summary TEXT NOT NULL DEFAULT '',
  archived_at    TEXT,
  created_by     TEXT NOT NULL,
  updated_by     TEXT NOT NULL,
  created_at     TEXT NOT NULL,
  updated_at     TEXT NOT NULL,
  version        INTEGER NOT NULL DEFAULT 1
);

CREATE INDEX IF NOT EXISTS idx_idea_items_stage ON idea_items (archived_at, stage, updated_at DESC);
CREATE INDEX IF NOT EXISTS idx_idea_items_symbol ON idea_items (symbol);
CREATE INDEX IF NOT EXISTS idx_idea_items_direction ON idea_items (direction);
