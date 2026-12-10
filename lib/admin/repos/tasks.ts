import "server-only";
import { sql } from "../db";

// Owner → staff work assignments ("restock Linen Shirt M/L", "update fabric
// metres", …). Staff see only their own; the owner sees everything.
//
// Schema lives in migrations/0013_tasks.sql for Postgres. For the local SQLite
// file we create the table lazily on first use so lib/admin/db.ts (ring-fenced)
// does not need to change.

import type { TaskStatus, TaskType, TaskPriority } from "../task-meta";
export type { TaskStatus, TaskType, TaskPriority } from "../task-meta";
export { TASK_TYPES } from "../task-meta";

export type Task = {
  id: number;
  title: string;
  description: string;
  type: TaskType;
  priority: TaskPriority;
  status: TaskStatus;
  product_slug: string | null;
  assigned_to: number | null;
  created_by: number | null;
  due_date: string | null;
  staff_note: string;
  created_at: string;
  updated_at: string;
  completed_at: string | null;
};

export type TaskRow = Task & {
  assignee_name: string | null;
  creator_name: string | null;
  product_name: string | null;
};

let ensured = false;
async function ensureTable(): Promise<void> {
  if (ensured) return;
  if (process.env.DB_DRIVER !== "postgres") {
    await sql.run(
      `CREATE TABLE IF NOT EXISTS tasks (
         id           INTEGER PRIMARY KEY AUTOINCREMENT,
         title        TEXT NOT NULL,
         description  TEXT NOT NULL DEFAULT '',
         type         TEXT NOT NULL DEFAULT 'stock',
         priority     TEXT NOT NULL DEFAULT 'normal',
         status       TEXT NOT NULL DEFAULT 'open',
         product_slug TEXT,
         assigned_to  INTEGER REFERENCES users(id) ON DELETE SET NULL,
         created_by   INTEGER REFERENCES users(id) ON DELETE SET NULL,
         due_date     TEXT,
         staff_note   TEXT NOT NULL DEFAULT '',
         created_at   TEXT NOT NULL DEFAULT (datetime('now')),
         updated_at   TEXT NOT NULL DEFAULT (datetime('now')),
         completed_at TEXT
       )`,
    );
    await sql.run(`CREATE INDEX IF NOT EXISTS idx_tasks_assignee ON tasks(assigned_to, status)`);
  }
  ensured = true;
}

const SELECT = `
  SELECT t.*, a.name AS assignee_name, c.name AS creator_name, p.name AS product_name
    FROM tasks t
    LEFT JOIN users a ON a.id = t.assigned_to
    LEFT JOIN users c ON c.id = t.created_by
    LEFT JOIN products p ON p.slug = t.product_slug`;

export async function listTasks(opts: {
  assignedTo?: number;
  status?: TaskStatus | "active" | "all";
} = {}): Promise<TaskRow[]> {
  await ensureTable();
  const where: string[] = [];
  const params: unknown[] = [];
  if (opts.assignedTo !== undefined) { where.push("t.assigned_to = ?"); params.push(opts.assignedTo); }
  if (opts.status === "active") where.push("t.status IN ('open','in_progress')");
  else if (opts.status && opts.status !== "all") { where.push("t.status = ?"); params.push(opts.status); }
  return sql.all<TaskRow>(
    `${SELECT} ${where.length ? "WHERE " + where.join(" AND ") : ""}
     ORDER BY CASE t.status WHEN 'in_progress' THEN 0 WHEN 'open' THEN 1 WHEN 'done' THEN 2 ELSE 3 END,
              CASE t.priority WHEN 'high' THEN 0 WHEN 'normal' THEN 1 ELSE 2 END,
              t.id DESC`,
    params,
  );
}

export async function getTask(id: number): Promise<TaskRow | null> {
  await ensureTable();
  return sql.get<TaskRow>(`${SELECT} WHERE t.id = ?`, [id]);
}

export async function countActiveTasks(assignedTo?: number): Promise<number> {
  await ensureTable();
  const row = assignedTo === undefined
    ? await sql.get<{ n: number | string }>(`SELECT COUNT(*) AS n FROM tasks WHERE status IN ('open','in_progress')`)
    : await sql.get<{ n: number | string }>(
        `SELECT COUNT(*) AS n FROM tasks WHERE assigned_to = ? AND status IN ('open','in_progress')`,
        [assignedTo],
      );
  return Number(row?.n ?? 0);
}

export type TaskInput = {
  title: string;
  description: string;
  type: TaskType;
  priority: TaskPriority;
  product_slug: string | null;
  assigned_to: number | null;
  due_date: string | null;
};

export async function createTask(input: TaskInput, createdBy: number): Promise<number> {
  await ensureTable();
  const r = await sql.run(
    `INSERT INTO tasks (title, description, type, priority, product_slug, assigned_to, created_by, due_date)
     VALUES (?, ?, ?, ?, ?, ?, ?, ?) RETURNING id`,
    [input.title, input.description, input.type, input.priority, input.product_slug,
     input.assigned_to, createdBy, input.due_date],
  );
  return Number(r.rows[0].id);
}

export async function updateTask(id: number, input: TaskInput): Promise<void> {
  await ensureTable();
  await sql.run(
    `UPDATE tasks SET title = ?, description = ?, type = ?, priority = ?, product_slug = ?,
            assigned_to = ?, due_date = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?`,
    [input.title, input.description, input.type, input.priority, input.product_slug,
     input.assigned_to, input.due_date, id],
  );
}

export async function setTaskStatus(id: number, status: TaskStatus, staffNote?: string): Promise<void> {
  await ensureTable();
  const finished = status === "done" || status === "cancelled";
  await sql.run(
    `UPDATE tasks SET status = ?, staff_note = COALESCE(?, staff_note), updated_at = CURRENT_TIMESTAMP,
            completed_at = ${finished ? "CURRENT_TIMESTAMP" : "NULL"} WHERE id = ?`,
    [status, staffNote ?? null, id],
  );
}

export async function deleteTask(id: number): Promise<void> {
  await ensureTable();
  await sql.run("DELETE FROM tasks WHERE id = ?", [id]);
}

/** Used when a teammate is removed: their open work returns to the pool. */
export async function reassignOpenTasks(fromUser: number, toUser: number | null): Promise<void> {
  await ensureTable();
  await sql.run(
    `UPDATE tasks SET assigned_to = ?, updated_at = CURRENT_TIMESTAMP
      WHERE assigned_to = ? AND status IN ('open','in_progress')`,
    [toUser, fromUser],
  );
}
