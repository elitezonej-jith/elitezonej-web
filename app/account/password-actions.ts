"use server";
import { ipFromHeaders } from "@/lib/client-ip";
import { headers } from "next/headers";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { rateLimit } from "../../lib/admin/rate-limit";
import { hashPassword, verifyPassword } from "../../lib/storefront/auth";
import {
  requireCustomer,
  getCurrentCustomerSessionId,
  PASSWORD_SET_MAX_SESSION_AGE_SEC,
} from "../../lib/storefront/session";
import {
  getCustomerPasswordHash,
  getCustomerSessionAgeSeconds,
  replaceCustomerPassword,
  revokeOtherCustomerSessions,
  setCustomerPasswordIfUnset,
} from "../../lib/admin/repos/customer-auth";
import { logAudit } from "../../lib/admin/repos/audit";

export type PasswordState = {
  ok?: boolean;
  message?: string;
  error?: string;
  /** Set when the session is too old to set a password: the UI should send
   *  the customer to sign in again with an email code. */
  reauth?: boolean;
};

// Same minimum as SignUpSchema in ./actions.ts; same maximum as sign-in.
const NewPassword = z
  .string()
  .min(8, "Password must be at least 8 characters.")
  .max(200, "Password must be at most 200 characters.");

const SetSchema = z
  .object({ password: NewPassword, confirm: z.string().max(200) })
  .refine(d => d.password === d.confirm, { message: "The passwords don't match.", path: ["confirm"] });

const ChangeSchema = z
  .object({
    current: z.string().min(1, "Enter your current password.").max(200),
    password: NewPassword,
    confirm: z.string().max(200),
  })
  .refine(d => d.password === d.confirm, { message: "The passwords don't match.", path: ["confirm"] });

const GENERIC = "We couldn't update your password. Please reload the page and try again.";
const TOO_MANY = "Too many attempts. Please try again later.";
const WINDOW_MS = 15 * 60 * 1000;

function firstIssue(err: z.ZodError): string {
  return err.issues[0]?.message ?? "Please check the form.";
}

async function clientIp(): Promise<string> {
  const h = await headers();
  return ipFromHeaders(h);
}

/** Per-customer and per-IP budget shared by both actions. Every attempt
 *  counts (success or failure), so a stolen session can't brute-force the
 *  current password. */
async function withinRateLimit(customerId: number): Promise<boolean> {
  const ip = await clientIp();
  const perCustomer = rateLimit(`cust-pw:${customerId}`, 5, WINDOW_MS);
  const perIp = rateLimit(`cust-pw-ip:${ip}`, 20, WINDOW_MS);
  return perCustomer.ok && perIp.ok;
}

/** First password for a customer who has none (guest / email code / Google).
 *  Allowed only from a session created in the last 15 minutes. */
export async function setPasswordAction(_prev: PasswordState, fd: FormData): Promise<PasswordState> {
  const me = await requireCustomer();
  if (!(await withinRateLimit(me.id))) return { error: TOO_MANY };

  const parsed = SetSchema.safeParse({
    password: String(fd.get("password") ?? ""),
    confirm: String(fd.get("confirm") ?? ""),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error) };

  const sid = await getCurrentCustomerSessionId();
  if (!sid) return { error: GENERIC };
  const age = await getCustomerSessionAgeSeconds(sid, me.id);
  if (age === null || age > PASSWORD_SET_MAX_SESSION_AGE_SEC) {
    return {
      reauth: true,
      error: "For your security, sign in again with an email code to set a password.",
    };
  }

  const hash = await hashPassword(parsed.data.password);
  // Compare-and-set: fails if a password already exists (stale form / race).
  if (!(await setCustomerPasswordIfUnset(me.id, hash))) return { error: GENERIC };

  const revoked = await revokeOtherCustomerSessions(me.id, sid);
  await logAudit({
    user_id: null,
    action: "customer_password_set",
    entity: "customer",
    entity_id: String(me.id),
    payload: { revoked_sessions: revoked },
  });
  revalidatePath("/account");
  return {
    ok: true,
    message: "Password set. You can now sign in with your email and password. Other devices have been signed out.",
  };
}

/** Change an existing password; the current password is required. */
export async function changePasswordAction(_prev: PasswordState, fd: FormData): Promise<PasswordState> {
  const me = await requireCustomer();
  if (!(await withinRateLimit(me.id))) return { error: TOO_MANY };

  const parsed = ChangeSchema.safeParse({
    current: String(fd.get("current") ?? ""),
    password: String(fd.get("password") ?? ""),
    confirm: String(fd.get("confirm") ?? ""),
  });
  if (!parsed.success) return { error: firstIssue(parsed.error) };
  if (parsed.data.current === parsed.data.password) {
    return { error: "Choose a new password that is different from your current one." };
  }

  const sid = await getCurrentCustomerSessionId();
  if (!sid) return { error: GENERIC };

  const oldHash = await getCustomerPasswordHash(me.id);
  if (!oldHash) return { error: GENERIC };
  if (!(await verifyPassword(parsed.data.current, oldHash))) {
    return { error: "Your current password is incorrect." };
  }

  const newHash = await hashPassword(parsed.data.password);
  // Compare-and-set against the hash we verified, so concurrent changes can't both win.
  if (!(await replaceCustomerPassword(me.id, oldHash, newHash))) return { error: GENERIC };

  const revoked = await revokeOtherCustomerSessions(me.id, sid);
  await logAudit({
    user_id: null,
    action: "customer_password_changed",
    entity: "customer",
    entity_id: String(me.id),
    payload: { revoked_sessions: revoked },
  });
  revalidatePath("/account");
  return { ok: true, message: "Password changed. Other devices have been signed out." };
}
