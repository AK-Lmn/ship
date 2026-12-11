-- Run once on the live database (not idempotent): the Sevalla deploy target and each person's sealed Sevalla API key.
-- bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0005_sevalla_target.sql
ALTER TABLE projects ADD COLUMN target TEXT NOT NULL DEFAULT 'fleet';
ALTER TABLE projects ADD COLUMN sevalla_app_id TEXT;
ALTER TABLE projects ADD COLUMN sevalla_env_names TEXT;
CREATE TABLE IF NOT EXISTS user_keys (
  user_login TEXT NOT NULL,
  provider TEXT NOT NULL,
  key_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (user_login, provider)
);
