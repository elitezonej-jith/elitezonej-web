import { notFound } from "next/navigation";
import { requireRole } from "../../../../lib/admin/session";
import { listUsers } from "../../../../lib/admin/repos/users";
import { listProducts } from "../../../../lib/admin/repos/products";
import { getTask } from "../../../../lib/admin/repos/tasks";
import PageHead from "../../components/PageHead";
import TaskForm from "../TaskForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Edit task · Console" };

export default async function EditTaskPage({ params }: { params: Promise<{ id: string }> }) {
  await requireRole("owner");
  const { id } = await params;
  const task = Number(id) ? await getTask(Number(id)) : null;
  if (!task) notFound();
  const [users, products] = await Promise.all([listUsers(), listProducts({ status: "all", limit: 500 })]);
  return (
    <div className="stu-page">
      <PageHead title="Edit task" back={{ href: "/studio/tasks", label: "Tasks" }} />
      <section className="stu-card" style={{ maxWidth: 720 }}>
        <div className="stu-card__body">
          <TaskForm task={task}
            people={users.map((u) => ({ id: u.id, name: u.name, role: u.role }))}
            products={products.map((p) => ({ slug: p.slug, name: p.name }))} />
        </div>
      </section>
    </div>
  );
}
