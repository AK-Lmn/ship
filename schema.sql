-- Idempotent: re-run with `bunx wrangler@4 d1 execute flisk-ship --remote --file schema.sql`.

-- A GitHub repo someone wants online. owner/repo are validated before they are stored.
-- user_login is the signed-in person who added it; only they can deploy or read it.
CREATE TABLE IF NOT EXISTS projects (
  id TEXT PRIMARY KEY,
  owner TEXT NOT NULL,
  repo TEXT NOT NULL,
  user_login TEXT NOT NULL DEFAULT '',
  slug TEXT,
  created_at TEXT NOT NULL
);

-- One attempt to put a project online. status: queued, running, live, failed. log is plain text, one line per step.
CREATE TABLE IF NOT EXISTS deployments (
  id TEXT PRIMARY KEY,
  project_id TEXT NOT NULL,
  pod_id TEXT,
  status TEXT NOT NULL,
  url TEXT,
  log TEXT NOT NULL DEFAULT '',
  static INTEGER NOT NULL DEFAULT 0,
  created_at TEXT NOT NULL
);
CREATE INDEX IF NOT EXISTS deployments_project ON deployments(project_id, created_at);

CREATE INDEX IF NOT EXISTS projects_slug ON projects(slug);

-- Environment values a project's app needs (API keys, auth secrets). value_enc is AES-GCM sealed under the
-- SECRETS_KEY Worker secret (src/secrets.js); only names are ever shown back.
CREATE TABLE IF NOT EXISTS project_secrets (
  project_id TEXT NOT NULL,
  name TEXT NOT NULL,
  value_enc TEXT NOT NULL,
  updated_at TEXT NOT NULL,
  PRIMARY KEY (project_id, name)
);

-- The built files of a static site (Jekyll _site). Served by ship itself, so the site outlives its pod.
CREATE TABLE IF NOT EXISTS site_files (
  deployment_id TEXT NOT NULL,
  path TEXT NOT NULL,
  type TEXT NOT NULL,
  size INTEGER NOT NULL,
  data BLOB NOT NULL,
  PRIMARY KEY (deployment_id, path)
);
