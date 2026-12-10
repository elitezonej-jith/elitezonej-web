"use server";
import { cookies } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import {
  SESSION_COOKIE,
  SESSION_COOKIE_OPTIONS,
  createSession,
  destroyAllSessionsForUser,
  hashPassword,
  verifyPassword,
} from "../../../lib/admin/auth";
import {
  createUser, deleteUser, getUserAuthById, getUserByEmail, getUserById, listUsers,
  setUserPassword, setUserRole,
} from "../../../lib/admin/repos/users";
import { reassignOpenTasks } from "../../../lib/admin/repos/tasks";
import { logAudit } from "../../../lib/admin/repos/audit";
import { requireRole, requireUser } from "../../../lib/admin/session";

export type ActionState = { error?: string; ok?: boolean };

const InviteSchema = z.object({
  email: z.string().email(),
  password: z.string().min(8),
  name: z.string().min(2),
  role: z.enum(["owner", "staff"]),
});

/** Owner-only: create a teammate (staff or another owner). */
export async function inviteUserAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const me = await requireRole("owner");
  const parsed = InviteSchema.safeParse({
    email: formData.get("email"),
    password: formData.get("password"),
    name: formData.get("name"),
    role: formData.get("role"),
  });
  if (!parsed.success) return { error: "Invalid input — email, name, password ≥ 8 chars." };
  if (await getUserByEmail(parsed.data.email)) return { error: "Email already exists." };
  const hash = await hashPassword(parsed.data.password);
  const id = await createUser({ ...parsed.data, password_hash: hash });
  await logAudit({ user_id: me.id, action: "invite_user", entity: "user", entity_id: String(id), payload: { email: parsed.data.email, role: parsed.data.role } });
  revalidatePath("/studio/team");
  revalidatePath("/studio/settings");
  return { ok: true };
}

/** Any signed-in user: change own password; other sessions are revoked. */
export async function changePasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const me = await requireUser("/studio/login");
  const current = String(formData.get("current") ?? "");
  const next = String(formData.get("next") ?? "");
  if (next.length < 8) return { error: "New password must be at least 8 characters." };
  const u = await getUserAuthById(me.id);
  if (!u) return { error: "Account not found." };
  const ok = await verifyPassword(current, u.password_hash);
  if (!ok) return { error: "Current password incorrect." };
  const hash = await hashPassword(next);
  await setUserPassword(me.id, hash);
  // Revoke every outstanding session (a leaked/old session must not survive a
  // password change), then rotate a fresh one so this device stays signed in.
  await destroyAllSessionsForUser(me.id);
  const sess = await createSession(me.id);
  const c = await cookies();
  c.set(SESSION_COOKIE, sess.id, { ...SESSION_COOKIE_OPTIONS, expires: new Date(sess.expires_at) });
  await logAudit({ user_id: me.id, action: "change_password", entity: "user", entity_id: String(me.id) });
  return { ok: true };
}

/** Owner-only: set a new password for a teammate (they are signed out everywhere). */
export async function resetUserPasswordAction(_prev: ActionState, formData: FormData): Promise<ActionState> {
  const me = await requireRole("owner");
  const id = Number(formData.get("id"));
  const password = String(formData.get("password") ?? "");
  if (!id) return { error: "Missing user." };
  if (password.length < 8) return { error: "Password must be at least 8 characters." };
  const target = await getUserById(id);
  if (!target) return { error: "User not found." };
  await setUserPassword(id, await hashPassword(password));
  await destroyAllSessionsForUser(id);
  await logAudit({ user_id: me.id, action: "reset_password", entity: "user", entity_id: String(id) });
  return { ok: true };
}

/** Owner-only: promote / demote. The last owner can never be demoted. */
export async function setUserRoleAction(formData: FormData): Promise<void> {
  const me = await requireRole("owner");
  const id = Number(formData.get("id"));
  const role = formData.get("role") === "owner" ? "owner" : "staff";
  const target = id ? await getUserById(id) : null;
  if (!target || target.id === me.id || target.role === role) return;
  await setUserRole(id, role);
  await destroyAllSessionsForUser(id); // force re-login so the new role applies cleanly
  await logAudit({ user_id: me.id, action: "set_role", entity: "user", entity_id: String(id), payload: { role } });
  revalidatePath("/studio/team");
}

/** Owner-only: remove a teammate. Their open tasks go back to the unassigned pool. */
export async function deleteUserAction(formData: FormData): Promise<void> {
  const me = await requireRole("owner");
  const id = Number(formData.get("id"));
  if (!id) return;
  const target = await getUserById(id);
  if (!target || target.id === me.id) return;
  if (target.role === "owner") {
    const owners = (await listUsers()).filter((u) => u.role === "owner");
    if (owners.length <= 1) return;
  }
  await reassignOpenTasks(id, null);
  await destroyAllSessionsForUser(id);
  await deleteUser(id);
  await logAudit({ user_id: me.id, action: "delete_user", entity: "user", entity_id: String(id) });
  revalidatePath("/studio/team");
  revalidatePath("/studio/tasks");
}
