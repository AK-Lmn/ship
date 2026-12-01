-- Run once on the live database (not idempotent): the name under app.flisk.si, then fill it for existing projects.
-- bunx wrangler@4 d1 execute flisk-ship --remote --file migrations/0003_project_slug.sql
ALTER TABLE projects ADD COLUMN slug TEXT;
