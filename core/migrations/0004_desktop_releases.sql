-- Core migration 0004: desktop app releases served by the update route (/desktop/update/...).
-- Rows are inserted by the release script. The signed installer files live in R2 under file_key.

CREATE TABLE desktop_releases (
  release_id INTEGER PRIMARY KEY AUTOINCREMENT,
  version    TEXT NOT NULL,                        -- semver, e.g. 1.4.0 or 1.5.0-beta.2
  channel    TEXT NOT NULL CHECK (channel IN ('beta','stable')),
  target     TEXT NOT NULL,                        -- darwin, windows or linux
  arch       TEXT NOT NULL,                        -- x86_64 or aarch64
  file_key   TEXT NOT NULL,                        -- object key in the pm-desktop R2 bucket
  signature  TEXT NOT NULL,                        -- Tauri updater signature of the file
  notes      TEXT NOT NULL DEFAULT '',
  pub_date   TEXT NOT NULL,                        -- ISO UTC time the release was published
  UNIQUE (version, target, arch)
);
