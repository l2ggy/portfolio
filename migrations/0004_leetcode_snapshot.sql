CREATE TABLE leetcode_snapshot (
  profile TEXT PRIMARY KEY CHECK (profile = 'lagsterino'),
  last_attempt_day TEXT NOT NULL,
  snapshot_json TEXT CHECK (json_valid(snapshot_json))
) WITHOUT ROWID;
