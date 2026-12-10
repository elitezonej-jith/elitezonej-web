-- 0013_tasks — owner → staff task assignments (Postgres path).
-- The local SQLite DB creates this table lazily from lib/admin/repos/tasks.ts.

BEGIN;

CREATE TABLE IF NOT EXISTS tasks (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  title        TEXT NOT NULL,
  description  TEXT NOT NULL DEFAULT '',
  type         TEXT NOT NULL DEFAULT 'stock',
  priority     TEXT NOT NULL DEFAULT 'normal',
  status       TEXT NOT NULL DEFAULT 'open',
  product_slug TEXT,
  assigned_to  BIGINT REFERENCES users(id) ON DELETE SET NULL,
  created_by   BIGINT REFERENCES users(id) ON DELETE SET NULL,
  due_date     TEXT,
  staff_note   TEXT NOT NULL DEFAULT '',
  created_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  updated_at   TIMESTAMPTZ NOT NULL DEFAULT now(),
  completed_at TIMESTAMPTZ
);
CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assigned_to, status);

INSERT INTO schema_migrations (version) VALUES ('0013_tasks')
ON CONFLICT (version) DO NOTHING;

COMMIT;
