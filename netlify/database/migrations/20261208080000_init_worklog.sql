-- WorkLog Assistant v2 Initial Postgres Schema
-- Applied automatically by Netlify Database on deploy

CREATE TABLE IF NOT EXISTS users (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT UNIQUE NOT NULL,
  full_name TEXT NOT NULL,
  username TEXT NOT NULL DEFAULT '',
  folder_name TEXT NOT NULL,
  role TEXT NOT NULL DEFAULT 'Staff',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS tasks (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT 'Umum',
  title TEXT NOT NULL,
  description TEXT NOT NULL DEFAULT '',
  received_from TEXT NOT NULL DEFAULT '',
  received_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  deadline TIMESTAMPTZ,
  priority TEXT NOT NULL DEFAULT 'Sedang',
  status TEXT NOT NULL DEFAULT 'Pending',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW(),
  completed_at TIMESTAMPTZ,
  reminded_2h BOOLEAN NOT NULL DEFAULT FALSE
);

CREATE TABLE IF NOT EXISTS worklogs (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT 'Umum',
  task_id INTEGER REFERENCES tasks(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  start_time TEXT NOT NULL DEFAULT '',
  end_time TEXT NOT NULL DEFAULT '',
  activity_name TEXT NOT NULL,
  output TEXT NOT NULL DEFAULT '',
  assigned_by TEXT NOT NULL DEFAULT '',
  status TEXT NOT NULL DEFAULT 'Selesai',
  obstacles TEXT NOT NULL DEFAULT '',
  drive_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS evidence_files (
  id SERIAL PRIMARY KEY,
  telegram_id TEXT NOT NULL DEFAULT '',
  user_name TEXT NOT NULL DEFAULT 'Umum',
  worklog_id INTEGER REFERENCES worklogs(id) ON DELETE SET NULL,
  date TEXT NOT NULL,
  filename TEXT NOT NULL,
  original_name TEXT NOT NULL,
  file_type TEXT NOT NULL DEFAULT 'file',
  file_size BIGINT NOT NULL DEFAULT 0,
  caption TEXT NOT NULL DEFAULT '',
  drive_file_id TEXT NOT NULL DEFAULT '',
  drive_url TEXT NOT NULL DEFAULT '',
  created_at TIMESTAMPTZ NOT NULL DEFAULT NOW()
);

CREATE TABLE IF NOT EXISTS app_settings (
  key TEXT PRIMARY KEY,
  value TEXT NOT NULL DEFAULT ''
);

-- Indexes for fast multi-user queries & deadline checks
CREATE INDEX IF NOT EXISTS idx_tasks_status_deadline ON tasks (status, deadline);
CREATE INDEX IF NOT EXISTS idx_tasks_telegram_id ON tasks (telegram_id);
CREATE INDEX IF NOT EXISTS idx_tasks_user_name ON tasks (user_name);
CREATE INDEX IF NOT EXISTS idx_worklogs_date ON worklogs (date);
CREATE INDEX IF NOT EXISTS idx_worklogs_date_tg ON worklogs (date, telegram_id);
CREATE INDEX IF NOT EXISTS idx_worklogs_user_name ON worklogs (user_name);
CREATE INDEX IF NOT EXISTS idx_worklogs_task_id ON worklogs (task_id);
CREATE INDEX IF NOT EXISTS idx_evidence_worklog_id ON evidence_files (worklog_id);
CREATE INDEX IF NOT EXISTS idx_evidence_date ON evidence_files (date);
