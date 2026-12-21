ALTER TABLE meet_items ADD COLUMN archived_at TEXT;
ALTER TABLE meet_items ADD COLUMN ic_result TEXT CHECK(ic_result IN ('resolved','cancelled'));
ALTER TABLE meet_items ADD COLUMN ic_note TEXT;
ALTER TABLE meet_items ADD COLUMN ic_by TEXT REFERENCES users(user_id);
ALTER TABLE meet_items ADD COLUMN ic_at TEXT;
