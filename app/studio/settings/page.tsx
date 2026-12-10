import Link from "next/link";
import { getSettings } from "../../../lib/admin/repos/settings";
import { listAudit } from "../../../lib/admin/repos/audit";
import { requireUser } from "../../../lib/admin/session";
import PageHead from "../components/PageHead";
import SettingsForm from "./SettingsForm";
import PasswordForm from "./PasswordForm";
import { dateTime } from "../../../lib/admin/format";

export const dynamic = "force-dynamic";
export const metadata = { title: "Settings · Console" };

export default async function SettingsPage() {
  const me = await requireUser();
  const isOwner = me.role === "owner";
  // Brand details and the activity log are owner-only; staff just manage their own password.
  const [settings, log] = isOwner
    ? await Promise.all([getSettings(), listAudit(40)])
    : [null, []];
  return (
    <div className="stu-page">
      <PageHead title="Settings" sub={isOwner ? "Brand details, your account, and the activity log." : "Your account."} />
      <div className={isOwner ? "stu-cols" : undefined}>
        <div className="stu-stack">
          {isOwner && settings && (
            <section className="stu-card">
              <header className="stu-card__head"><h3>Brand</h3></header>
              <div className="stu-card__body"><SettingsForm initial={settings} /></div>
            </section>
          )}
          <section className="stu-card">
            <header className="stu-card__head"><h3>Your password</h3></header>
            <div className="stu-card__body"><PasswordForm /></div>
          </section>
          {isOwner && (
            <p style={{ fontSize: 13, color: "var(--stu-text-3)" }}>
              Add or remove teammates and reset passwords on the <Link href="/studio/team">Team</Link> page.
            </p>
          )}
        </div>
        {isOwner && (
          <div className="stu-stack">
            <section className="stu-card">
              <header className="stu-card__head"><h3>Activity log</h3></header>
              <div className="stu-card__body" style={{ display: "flex", flexDirection: "column", gap: 8, maxHeight: 520, overflow: "auto" }}>
                {log.length === 0 ? <span style={{ color: "var(--stu-text-3)", fontSize: 13 }}>No activity yet.</span> : log.map((l) => (
                  <div key={l.id} style={{ fontSize: 13 }}>
                    <strong>{l.user_email ?? "system"}</strong> · <span style={{ color: "var(--stu-text-3)" }}>{l.action}</span>
                    <span style={{ color: "var(--stu-text-3)", fontSize: 12, display: "block" }}>{dateTime(l.created_at)} · {l.entity}{l.entity_id ? ` #${l.entity_id}` : ""}</span>
                  </div>
                ))}
              </div>
            </section>
          </div>
        )}
      </div>
    </div>
  );
}
