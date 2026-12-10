import Link from "next/link";
import { requireRole } from "../../../lib/admin/session";
import { listUsers } from "../../../lib/admin/repos/users";
import { listTasks } from "../../../lib/admin/repos/tasks";
import { deleteUserAction, setUserRoleAction } from "../actions/team";
import PageHead from "../components/PageHead";
import StatusTag from "../components/StatusTag";
import { dateTime } from "../../../lib/admin/format";
import InviteForm from "../settings/InviteForm";
import ResetPasswordForm from "./ResetPasswordForm";

export const dynamic = "force-dynamic";
export const metadata = { title: "Team · Console" };

export default async function TeamPage() {
  const me = await requireRole("owner");
  const [users, tasks] = await Promise.all([listUsers(), listTasks({ status: "all" })]);
  const stats = (id: number) => {
    const mine = tasks.filter((t) => t.assigned_to === id);
    return {
      active: mine.filter((t) => t.status === "open" || t.status === "in_progress").length,
      done: mine.filter((t) => t.status === "done").length,
    };
  };
  return (
    <div className="stu-page">
      <PageHead title="Team" sub="Owners see everything, including finance. Staff run the store floor: stock, catalogue and storefront content." />
      <div className="stu-cols">
        <section className="stu-card">
          <header className="stu-card__head"><h3>People</h3></header>
          <div className="stu-card__body--flush">
            <div className="stu-tbl-wrap">
              <table className="stu-tbl" data-testid="team-table">
                <thead><tr><th>Name</th><th>Role</th><th>Tasks</th><th>Last sign-in</th><th>Manage</th></tr></thead>
                <tbody>
                  {users.map((u) => {
                    const s = stats(u.id);
                    const self = u.id === me.id;
                    return (
                      <tr key={u.id}>
                        <td><strong>{u.name}</strong>{self ? " · you" : ""}
                          <span style={{ display: "block", fontSize: 12, color: "var(--stu-text-3)" }}>{u.email}</span></td>
                        <td><StatusTag tone={u.role === "owner" ? "brand" : "info"} label={u.role.toUpperCase()} /></td>
                        <td>{u.role === "staff" ? <Link href="/studio/tasks">{s.active} active · {s.done} done</Link> : "—"}</td>
                        <td>{u.last_login_at ? dateTime(u.last_login_at) : "Never"}</td>
                        <td>
                          {self ? <span style={{ color: "var(--stu-text-3)", fontSize: 13 }}>—</span> : (
                            <div style={{ display: "grid", gap: 6 }}>
                              <ResetPasswordForm id={u.id} name={u.name} />
                              <div style={{ display: "flex", gap: 6 }}>
                                <form action={setUserRoleAction}>
                                  <input type="hidden" name="id" value={u.id} />
                                  <button name="role" value={u.role === "owner" ? "staff" : "owner"}
                                          className="stu-btn stu-btn--ghost stu-btn--sm">
                                    Make {u.role === "owner" ? "staff" : "owner"}
                                  </button>
                                </form>
                                <form action={deleteUserAction}>
                                  <input type="hidden" name="id" value={u.id} />
                                  <button className="stu-btn stu-btn--danger stu-btn--sm">Remove</button>
                                </form>
                              </div>
                            </div>
                          )}
                        </td>
                      </tr>
                    );
                  })}
                </tbody>
              </table>
            </div>
          </div>
        </section>
        <section className="stu-card">
          <header className="stu-card__head"><h3>Add a teammate</h3></header>
          <div className="stu-card__body"><InviteForm /></div>
        </section>
      </div>
    </div>
  );
}
