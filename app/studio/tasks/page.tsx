import Link from "next/link";
import { requireUser } from "../../../lib/admin/session";
import { listUsers } from "../../../lib/admin/repos/users";
import { listProducts } from "../../../lib/admin/repos/products";
import { listTasks, TASK_TYPES, type TaskRow, type TaskStatus } from "../../../lib/admin/repos/tasks";
import { setTaskStatusAction, deleteTaskAction } from "../actions/tasks";
import PageHead from "../components/PageHead";
import StatusTag from "../components/StatusTag";
import EmptyState from "../components/EmptyState";
import { FlashToast } from "../components/Toast";
import { dateShort } from "../../../lib/admin/format";
import TaskForm from "./TaskForm";
import { istDay } from "../../../lib/time";

export const dynamic = "force-dynamic";
export const metadata = { title: "Tasks · Console" };

type SP = { searchParams: Promise<{ status?: string; flash?: string }> };

const STATUS_LABEL: Record<TaskStatus, string> = {
  open: "To do", in_progress: "In progress", done: "Done", cancelled: "Cancelled",
};
const STATUS_TONE: Record<TaskStatus, "info" | "brand" | "success" | "neutral"> = {
  open: "brand", in_progress: "info", done: "success", cancelled: "neutral",
};
const PRIORITY_TONE = { high: "warning", normal: "neutral", low: "neutral" } as const;
const typeLabel = (t: string) => TASK_TYPES.find((x) => x.value === t)?.label ?? t;

function overdue(t: TaskRow) {
  return !!t.due_date && (t.status === "open" || t.status === "in_progress") &&
    t.due_date < istDay();
}

export default async function TasksPage({ searchParams }: SP) {
  const me = await requireUser();
  const sp = await searchParams;
  const isOwner = me.role === "owner";
  const filter = (["active", "done", "cancelled", "all"].includes(sp.status ?? "") ? sp.status : "active") as
    "active" | "done" | "cancelled" | "all";

  const tasks = await listTasks({ assignedTo: isOwner ? undefined : me.id, status: filter });
  const [users, products] = isOwner
    ? await Promise.all([listUsers(), listProducts({ status: "all", limit: 500 })])
    : [[], []];

  const chip = (key: typeof filter, label: string) => (
    <Link key={key} href={`/studio/tasks?status=${key}`}
          className={`stu-filters__chip${filter === key ? " active" : ""}`}>{label}</Link>
  );

  return (
    <div className="stu-page">
      <FlashToast flash={sp.flash} />
      <PageHead
        title={isOwner ? "Tasks" : "My tasks"}
        sub={isOwner
          ? "Assign stock updates and store jobs to your team, and follow them to done."
          : "Jobs assigned to you by the owner. Update stock from Inventory, then mark the task done."}
      />

      <div className="stu-filters" style={{ marginBottom: 16 }}>
        {chip("active", "Active")}{chip("done", "Done")}
        {isOwner && chip("cancelled", "Cancelled")}{chip("all", "All")}
      </div>

      <div className={isOwner ? "stu-cols" : undefined}>
        <div className="stu-stack">
          {tasks.length === 0 ? (
            <EmptyState title={filter === "active" ? "Nothing to do right now" : "No tasks here"}
              body={isOwner ? "Create a task on the right and assign it to a teammate."
                            : "When the owner assigns you a job it will appear here."} />
          ) : tasks.map((t) => (
            <article key={t.id} className="stu-card" data-testid="task-card" data-status={t.status}>
              <header className="stu-card__head" style={{ gap: 12, flexWrap: "wrap" }}>
                <h3 style={{ margin: 0 }}>{t.title}</h3>
                <span style={{ display: "flex", gap: 6, flexWrap: "wrap" }}>
                  <StatusTag tone={STATUS_TONE[t.status]} label={STATUS_LABEL[t.status]} />
                  {t.priority === "high" && <StatusTag tone={PRIORITY_TONE.high} label="High priority" />}
                  {overdue(t) && <StatusTag tone="warning" label="Overdue" />}
                </span>
              </header>
              <div className="stu-card__body" style={{ display: "grid", gap: 10 }}>
                {t.description && <p style={{ margin: 0, color: "var(--stu-text-2)" }}>{t.description}</p>}
                <p style={{ margin: 0, fontSize: 13, color: "var(--stu-text-3)" }}>
                  {typeLabel(t.type)}
                  {isOwner && <> · {t.assignee_name ? <>assigned to <strong>{t.assignee_name}</strong></> : "unassigned"}</>}
                  {t.due_date && <> · due {dateShort(t.due_date)}</>}
                  {t.completed_at && <> · finished {dateShort(t.completed_at)}</>}
                </p>
                {t.product_slug && (
                  <p style={{ margin: 0, fontSize: 13 }}>
                    Product: <Link href={`/studio/products/${t.product_slug}`}>{t.product_name ?? t.product_slug}</Link>
                    {" · "}<Link href={`/studio/inventory?q=${encodeURIComponent(t.product_name ?? t.product_slug)}`}>Open in Inventory →</Link>
                  </p>
                )}
                {!t.product_slug && t.type === "stock" && (
                  <p style={{ margin: 0, fontSize: 13 }}><Link href="/studio/inventory">Go to Inventory →</Link></p>
                )}
                {t.staff_note && (
                  <p style={{ margin: 0, fontSize: 13, background: "var(--stu-bg)", padding: "8px 12px", borderRadius: "var(--stu-radius-sm)" }}>
                    <strong>Note:</strong> {t.staff_note}
                  </p>
                )}

                {(t.status === "open" || t.status === "in_progress") && (
                  <form action={setTaskStatusAction} style={{ display: "flex", gap: 8, flexWrap: "wrap", alignItems: "center" }}>
                    <input type="hidden" name="id" value={t.id} />
                    <input name="staff_note" className="stu-input" style={{ flex: "1 1 220px" }}
                           placeholder="Completion note (optional)" aria-label="Completion note" />
                    {t.status === "open" && (
                      <button name="status" value="in_progress" className="stu-btn stu-btn--ghost stu-btn--sm">Start</button>
                    )}
                    <button name="status" value="done" className="stu-btn stu-btn--primary stu-btn--sm">Mark done</button>
                    {isOwner && (
                      <button name="status" value="cancelled" className="stu-btn stu-btn--ghost stu-btn--sm">Cancel</button>
                    )}
                  </form>
                )}
                {isOwner && (
                  <div style={{ display: "flex", gap: 8 }}>
                    {(t.status === "done" || t.status === "cancelled") && (
                      <form action={setTaskStatusAction}>
                        <input type="hidden" name="id" value={t.id} />
                        <button name="status" value="open" className="stu-btn stu-btn--ghost stu-btn--sm">Reopen</button>
                      </form>
                    )}
                    <Link href={`/studio/tasks/${t.id}`} className="stu-btn stu-btn--ghost stu-btn--sm">Edit</Link>
                    <form action={deleteTaskAction}>
                      <input type="hidden" name="id" value={t.id} />
                      <button className="stu-btn stu-btn--danger stu-btn--sm">Delete</button>
                    </form>
                  </div>
                )}
              </div>
            </article>
          ))}
        </div>

        {isOwner && (
          <div className="stu-stack">
            <section className="stu-card">
              <header className="stu-card__head"><h3>New task</h3></header>
              <div className="stu-card__body">
                <TaskForm
                  people={users.map((u) => ({ id: u.id, name: u.name, role: u.role }))}
                  products={products.map((p) => ({ slug: p.slug, name: p.name }))}
                />
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
