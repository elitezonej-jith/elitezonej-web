"use client";
import { useActionState, useEffect, useRef } from "react";
import { createTaskAction, updateTaskAction, type TaskState } from "../actions/tasks";
import { TASK_TYPES } from "../../../lib/admin/task-meta";
import type { Task } from "../../../lib/admin/repos/tasks";

type Person = { id: number; name: string; role: string };
type ProductOpt = { slug: string; name: string };

const initial: TaskState = {};

export default function TaskForm({
  people, products, task,
}: {
  people: Person[];
  products: ProductOpt[];
  task?: Task;
}) {
  const [state, action, pending] = useActionState(task ? updateTaskAction : createTaskAction, initial);
  const formRef = useRef<HTMLFormElement>(null);
  useEffect(() => {
    if (state.ok && !task) formRef.current?.reset();
  }, [state.ok, task]);

  return (
    <form ref={formRef} action={action} className="stu-form" data-testid="task-form">
      {task && <input type="hidden" name="id" value={task.id} />}
      <label className="stu-field">
        <span className="stu-field__label">Task</span>
        <input name="title" required minLength={3} maxLength={140} className="stu-input"
               defaultValue={task?.title} placeholder="e.g. Restock Linen Shirt — sizes M and L" />
      </label>
      <label className="stu-field">
        <span className="stu-field__label">Details</span>
        <textarea name="description" className="stu-textarea" style={{ minHeight: 70 }}
                  defaultValue={task?.description} placeholder="What exactly should be done?" />
      </label>
      <div className="stu-row--3">
        <label className="stu-field">
          <span className="stu-field__label">Assign to</span>
          <select name="assigned_to" className="stu-select" defaultValue={task?.assigned_to ?? ""}>
            <option value="">Unassigned</option>
            {people.map((p) => (
              <option key={p.id} value={p.id}>{p.name} ({p.role})</option>
            ))}
          </select>
        </label>
        <label className="stu-field">
          <span className="stu-field__label">Type</span>
          <select name="type" className="stu-select" defaultValue={task?.type ?? "stock"}>
            {TASK_TYPES.map((t) => <option key={t.value} value={t.value}>{t.label}</option>)}
          </select>
        </label>
        <label className="stu-field">
          <span className="stu-field__label">Priority</span>
          <select name="priority" className="stu-select" defaultValue={task?.priority ?? "normal"}>
            <option value="low">Low</option>
            <option value="normal">Normal</option>
            <option value="high">High</option>
          </select>
        </label>
      </div>
      <div className="stu-row">
        <label className="stu-field">
          <span className="stu-field__label">Related product (optional)</span>
          <input name="product_slug" list="task-products" className="stu-input"
                 defaultValue={task?.product_slug ?? ""} placeholder="Start typing a product…" />
          <datalist id="task-products">
            {products.map((p) => <option key={p.slug} value={p.slug}>{p.name}</option>)}
          </datalist>
        </label>
        <label className="stu-field">
          <span className="stu-field__label">Due date (optional)</span>
          <input name="due_date" type="date" className="stu-input" defaultValue={task?.due_date ?? ""} />
        </label>
      </div>
      {state.error && <p role="alert" className="stu-form__error">{state.error}</p>}
      {state.ok && !task && <p className="stu-form__ok" role="status">Task created and assigned.</p>}
      <div>
        <button type="submit" className="stu-btn stu-btn--primary" disabled={pending}>
          {pending ? "Saving…" : task ? "Save changes" : "Create task"}
        </button>
      </div>
    </form>
  );
}
