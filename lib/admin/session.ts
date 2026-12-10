import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { SESSION_COOKIE, getSessionUser } from "./auth";
import type { Role, User } from "./types";

// One console, one login. Owner and staff share /studio; what each role sees
// is decided here (server-side) and mirrored in the nav (cosmetic only).

export async function getCurrentUser(): Promise<User | null> {
  const c = await cookies();
  const sid = c.get(SESSION_COOKIE)?.value;
  return getSessionUser(sid);
}

export async function requireUser(redirectTo = "/studio/login"): Promise<User> {
  const u = await getCurrentUser();
  if (!u) redirect(redirectTo);
  return u;
}

/** Owner-only gate. Staff are bounced to the dashboard with a notice. */
export async function requireRole(role: Role): Promise<User> {
  const u = await requireUser();
  if (role === "owner" && u.role !== "owner") {
    redirect("/studio?denied=1");
  }
  return u;
}
