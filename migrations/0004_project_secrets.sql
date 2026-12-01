-- Run once on the live database: bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0004_project_secrets.sql
CREATE TABLE IF NOT EXISTS project_secrets (
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, name)
);
