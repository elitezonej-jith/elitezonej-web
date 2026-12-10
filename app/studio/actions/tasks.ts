"use server";
import { revalidatePath } from "next/cache";
import { redirect } from "next/navigation";
import { z } from "zod";
import { requireRole, requireUser } from "../../../lib/admin/session";
import { logAudit } from "../../../lib/admin/repos/audit";
import { getUserById } from "../../../lib/admin/repos/users";
import {
  createTask, deleteTask, getTask, setTaskStatus, updateTask, type TaskInput,
} from "../../../lib/admin/repos/tasks";

export type TaskState = { error?: string; ok?: boolean };

const Schema = z.object({
  title: z.string().trim().min(3, "Give the task a short title (3+ characters).").max(140),
  description: z.string().trim().max(2000).default(""),
  type: z.enum(["stock", "catalog", "content", "order", "other"]),
  priority: z.enum(["low", "normal", "high"]),
  product_slug: z.string().trim().max(200).optional(),
  assigned_to: z.string().optional(),
  due_date: z.string().optional(),
});

async function parse(fd: FormData): Promise<{ input: TaskInput } | { error: string }> {
  const p = Schema.safeParse({
    title: fd.get("title"),
    description: fd.get("description") ?? "",
    type: fd.get("type") ?? "stock",
    priority: fd.get("priority") ?? "normal",
    product_slug: fd.get("product_slug") ?? "",
    assigned_to: fd.get("assigned_to") ?? "",
    due_date: fd.get("due_date") ?? "",
  });
  if (!p.success) return { error: p.error.issues[0]?.message ?? "Check the form." };
  const assigned = p.data.assigned_to ? Number(p.data.assigned_to) : null;
  if (assigned) {
    const u = await getUserById(assigned);
    if (!u) return { error: "That teammate no longer exists." };
  }
  const due = p.data.due_date && /^\d{4}-\d{2}-\d{2}$/.test(p.data.due_date) ? p.data.due_date : null;
  return {
    input: {
      title: p.data.title,
      description: p.data.description,
      type: p.data.type,
      priority: p.data.priority,
      product_slug: p.data.product_slug || null,
      assigned_to: assigned,
      due_date: due,
    },
  };
}

function refresh() {
  revalidatePath("/studio/tasks");
  revalidatePath("/studio");
}

/** Owner: create + assign a task. */
export async function createTaskAction(_prev: TaskState, fd: FormData): Promise<TaskState> {
  const me = await requireRole("owner");
  const r = await parse(fd);
  if ("error" in r) return { error: r.error };
  const id = await createTask(r.input, me.id);
  await logAudit({ user_id: me.id, action: "create_task", entity: "task", entity_id: String(id), payload: { assigned_to: r.input.assigned_to } });
  refresh();
  return { ok: true };
}

/** Owner: edit / reassign. */
export async function updateTaskAction(_prev: TaskState, fd: FormData): Promise<TaskState> {
  const me = await requireRole("owner");
  const id = Number(fd.get("id"));
  if (!id || !(await getTask(id))) return { error: "Task not found." };
  const r = await parse(fd);
  if ("error" in r) return { error: r.error };
  await updateTask(id, r.input);
  await logAudit({ user_id: me.id, action: "update_task", entity: "task", entity_id: String(id) });
  refresh();
  redirect("/studio/tasks?flash=Task+updated");
}

/** Owner: delete. */
export async function deleteTaskAction(fd: FormData): Promise<void> {
  const me = await requireRole("owner");
  const id = Number(fd.get("id"));
  if (!id) return;
  await deleteTask(id);
  await logAudit({ user_id: me.id, action: "delete_task", entity: "task", entity_id: String(id) });
  refresh();
}

/** Owner or the assignee: move a task along. Staff cannot touch others' tasks. */
export async function setTaskStatusAction(fd: FormData): Promise<void> {
  const me = await requireUser("/studio/login");
  const id = Number(fd.get("id"));
  const status = String(fd.get("status") ?? "");
  if (!id || !["open", "in_progress", "done", "cancelled"].includes(status)) return;
  const t = await getTask(id);
  if (!t) return;
  if (me.role !== "owner") {
    if (t.assigned_to !== me.id) return;          // not yours
    if (status === "cancelled") return;           // only the owner cancels
  }
  const note = fd.get("staff_note");
  await setTaskStatus(id, status as "open" | "in_progress" | "done" | "cancelled",
    typeof note === "string" && note.trim() ? note.trim().slice(0, 1000) : undefined);
  await logAudit({ user_id: me.id, action: "task_status", entity: "task", entity_id: String(id), payload: { status } });
  refresh();
}
