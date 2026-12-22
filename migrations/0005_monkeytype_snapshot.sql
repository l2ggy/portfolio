CREATE TABLE monkeytype_snapshot (
  profile TEXT PRIMARY KEY CHECK (profile = 'laggy'),
  snapshot_json TEXT NOT NULL CHECK (json_valid(snapshot_json)),
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
