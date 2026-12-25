DROP TABLE entries;
--> statement-breakpoint
DROP TABLE entry_details;
--> statement-breakpoint
CREATE TABLE records (
  id INTEGER PRIMARY KEY AUTOINCREMENT,
  title TEXT NOT NULL,
  source_name TEXT NOT NULL,
  source_format TEXT NOT NULL,
  source_size INTEGER NOT NULL,
  kind TEXT NOT NULL,
  target_format TEXT NOT NULL,
  output_size INTEGER NOT NULL,
  duration_sec REAL,
  width INTEGER,
  height INTEGER,
  settings TEXT NOT NULL,
  blob_key TEXT NOT NULL,
  mime TEXT NOT NULL,
  created_at INTEGER NOT NULL
);
