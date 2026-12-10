// Client-safe task constants (no server-only imports).
export type TaskStatus = "open" | "in_progress" | "done" | "cancelled";
export type TaskType = "stock" | "catalog" | "content" | "order" | "other";
export type TaskPriority = "low" | "normal" | "high";

export const TASK_TYPES: Array<{ value: TaskType; label: string }> = [
  { value: "stock", label: "Stock update" },
  { value: "catalog", label: "Catalogue change" },
  { value: "content", label: "Storefront content" },
  { value: "order", label: "Order / fulfilment" },
  { value: "other", label: "Other" },
];

