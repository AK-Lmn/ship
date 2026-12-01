-- Run once on the live database (not idempotent): adds the owner column to projects added before sign-in existed.
-- bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0002_project_owner.sql
ALTER TABLE projects ADD COLUMN user_login TEXT NOT NULL DEFAULT '';
