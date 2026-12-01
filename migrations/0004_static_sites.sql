-- Run once on the live database (not idempotent): built static sites stored in D1.
-- bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0004_static_sites.sql
ALTER TABLE deployments ADD COLUMN static INTEGER NOT NULL DEFAULT 0;
CREATE TABLE IF NOT EXISTS site_files (
  deployment_id TEXT NOT NULL,
  path TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (deployment_id, path)
);
