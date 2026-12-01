CREATE TABLE activity_snapshots (
  source TEXT PRIMARY KEY CHECK (source IN ('codeforces', 'chess')),
  profile TEXT NOT NULL,
  first_day TEXT NOT NULL,
  last_day TEXT NOT NULL CHECK (last_day >= first_day),
  counts_json TEXT NOT NULL CHECK (json_valid(counts_json)),
  updated_at TEXT NOT NULL
) WITHOUT ROWID;
