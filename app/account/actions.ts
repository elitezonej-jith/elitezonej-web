"use server";
import { ipFromHeaders } from "@/lib/client-ip";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { rateLimit, resetRateLimit } from "../../lib/admin/rate-limit";
import {
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_COOKIE_OPTIONS,
  hashPassword,
  verifyPassword,
  startSession,
  safeNextPath,
} from "../../lib/storefront/auth";
import { getCurrentCustomer } from "../../lib/storefront/session";
import {
  createAccount,
  getCustomerAuthByEmail,
  destroyCustomerSession,
  purgeExpiredCustomerSessions,
} from "../../lib/admin/repos/customer-auth";
import { createAndSendOtp, invalidateOtps, verifyOtp } from "../../lib/storefront/otp";
import { logAudit } from "../../lib/admin/repos/audit";
import { sql } from "../../lib/admin/db";

export type AuthState = {
  error?: string;
  ok?: boolean;
  /** Submitted values echoed back so the form survives a validation error.
   *  Never includes the password. */
  values?: { first_name?: string; last_name?: string; email?: string; phone?: string };
};

/** Join every zod issue into one human message so the form reports all
 *  problems at once instead of one-at-a-time across resubmits. */
function zodMessage(err: import("zod").ZodError): string {
  const msgs = [...new Set(err.issues.map(i => i.message))];
  return msgs.join(" · ") || "Please complete the form.";
}

// A fixed invalid bcrypt hash so a missing/guest account still costs one
// bcrypt compare — defeats email-enumeration via response timing.
const DUMMY_HASH = "$2a$12$invalidinvalidinvalidinvaliduO0000000000000000000000000000";

const SignUpSchema = z.object({
  first_name: z.string().min(1, "First name is required").max(60),
  last_name: z.string().min(1, "Last name is required").max(60),
  email: z.string().email("Enter a valid email").max(160),
  phone: z.string().max(40).optional().default(""),
  password: z.string().min(8, "Password must be at least 8 characters").max(200),
  next: z.string().optional(),
});

const SignInSchema = z.object({
  email: z.string().email("Enter a valid email").max(160),
  password: z.string().min(1, "Password is required").max(200),
  next: z.string().optional(),
});

async function reqMeta() {
  const h = await headers();
  return {
    ip: ipFromHeaders(h),
    ua: h.get("user-agent") || null,
  };
}

async function setSessionCookie(customerId: number, ip: string, ua: string | null) {
  const sess = await startSession(customerId, ip, ua);
  const c = await cookies();
  c.set(CUSTOMER_SESSION_COOKIE, sess.id, {
    ...CUSTOMER_COOKIE_OPTIONS,
    expires: new Date(sess.expires_at),
  });
}

export async function signUpAction(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const { ip, ua } = await reqMeta();
  // Echo back everything except the password so a rejected form keeps its state.
  const submitted = {
    first_name: String(fd.get("first_name") ?? ""),
    last_name: String(fd.get("last_name") ?? ""),
    email: String(fd.get("email") ?? ""),
    phone: String(fd.get("phone") ?? ""),
  };
  if (!rateLimit(`cust-signup:${ip}`, 6, 60 * 60 * 1000).ok) {
    return { error: "Too many attempts. Please try again later.", values: submitted };
  }
  const parsed = SignUpSchema.safeParse({
    ...submitted,
    password: fd.get("password") ?? "",
    next: fd.get("next") ?? undefined,
  });
  if (!parsed.success) {
    return { error: zodMessage(parsed.error), values: submitted };
  }

  let customerId: number;
  try {
    customerId = await createAccount({
      email: parsed.data.email,
      first_name: parsed.data.first_name,
      last_name: parsed.data.last_name,
      phone: parsed.data.phone || null,
      password_hash: await hashPassword(parsed.data.password),
    });
  } catch (err) {
    if ((err as Error).message === "ACCOUNT_EXISTS") {
      return { error: "An account with this email already exists. Please sign in.", values: submitted };
    }
    if ((err as Error).message === "GUEST_EXISTS") {
      return {
        error:
          "You've shopped with this email before. Sign in with an email code (or Google) to open your account — you can then set a password from your account page.",
        values: submitted,
      };
    }
    throw err;
  }

  await setSessionCookie(customerId, ip, ua);
  await logAudit({
    user_id: null,
    action: "customer_signup",
    entity: "customer",
    entity_id: String(customerId),
  });
  redirect(safeNextPath(parsed.data.next));
}

export async function signInAction(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const { ip, ua } = await reqMeta();
  const email = String(fd.get("email") ?? "");
  const parsed = SignInSchema.safeParse({
    email,
    password: fd.get("password") ?? "",
    next: fd.get("next") ?? undefined,
  });
  if (!parsed.success) return { error: "Enter a valid email and password.", values: { email } };

  const rlKey = `cust-signin:${ip}:${parsed.data.email.toLowerCase()}`;
  const rlRaw = rateLimit(rlKey, 10, 15 * 60 * 1000);
  // Per-account cap across all IPs (stops distributed password guessing).
  const acct = rateLimit(`cust-signin-acct:${parsed.data.email.toLowerCase()}`, 30, 15 * 60 * 1000);
  const rl = acct.ok ? rlRaw : acct;
  if (!rl.ok) {
    return { error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} min.`, values: { email } };
  }

  const account = await getCustomerAuthByEmail(parsed.data.email);
  const hashForCompare = account?.password_hash ?? DUMMY_HASH;
  const ok = await verifyPassword(parsed.data.password, hashForCompare);
  if (!account || !account.password_hash || !ok) {
    return { error: "No account matches those credentials.", values: { email } };
  }

  resetRateLimit(rlKey);
  purgeExpiredCustomerSessions(); // opportunistic cleanup of abandoned expired rows
  await setSessionCookie(account.id, ip, ua);
  await logAudit({
    user_id: null,
    action: "customer_signin",
    entity: "customer",
    entity_id: String(account.id),
  });
  redirect(safeNextPath(parsed.data.next));
}

export async function signOutAction(): Promise<void> {
  const c = await cookies();
  const sid = c.get(CUSTOMER_SESSION_COOKIE)?.value;
  if (sid) destroyCustomerSession(sid);
  c.delete(CUSTOMER_SESSION_COOKIE);
  redirect("/");
}

const ProfileSchema = z.object({
  first_name: z.string().min(1).max(60),
  last_name: z.string().min(1).max(60),
  phone: z.string().max(40).optional().default(""),
  city: z.string().max(80).optional().default(""),
});

export async function updateProfileAction(_prev: AuthState, fd: FormData): Promise<AuthState> {
  const me = await getCurrentCustomer();
  if (!me) return { error: "Please sign in." };
  const parsed = ProfileSchema.safeParse({
    first_name: fd.get("first_name") ?? "",
    last_name: fd.get("last_name") ?? "",
    phone: fd.get("phone") ?? "",
    city: fd.get("city") ?? "",
  });
  if (!parsed.success) return { error: "Please check the form." };
  await sql.run(
    "UPDATE customers SET first_name = ?, last_name = ?, phone = ?, city = ? WHERE id = ?",
    [parsed.data.first_name, parsed.data.last_name, parsed.data.phone || null, parsed.data.city || null, me.id],
  );
  await logAudit({
    user_id: null,
    action: "customer_profile_update",
    entity: "customer",
    entity_id: String(me.id),
  });
  return { ok: true };
}

// ── OTP (passwordless) login ──────────────────────────────────────────────

export type OtpState = {
  step: "email" | "code";
  email?: string;
  error?: string;
};

export async function sendOtpAction(_prev: OtpState, fd: FormData): Promise<OtpState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  if (!email || !z.string().email().safeParse(email).success) {
    return { step: "email", error: "Enter a valid email address." };
  }

  const { ip } = await reqMeta();
  const rl = rateLimit(`otp:${ip}`, 6, 60 * 60 * 1000);
  // Per-address cap too: no IP trick can turn this into an email bomb.
  const perEmail = rateLimit(`otp-send:${email}`, 5, 60 * 60 * 1000);
  if (!rl.ok || !perEmail.ok) return { step: "email", email, error: "Too many attempts. Try again later." };

  const result = await createAndSendOtp(email);
  if (!result.ok) return { step: "email", email, error: result.error };

  return { step: "code", email };
}

export async function verifyOtpAction(_prev: OtpState, fd: FormData): Promise<OtpState> {
  const email = String(fd.get("email") ?? "").trim().toLowerCase();
  const code = String(fd.get("code") ?? "").trim();
  const next = String(fd.get("next") ?? "");

  if (!code || code.length !== 6) {
    return { step: "code", email, error: "Enter the 6-digit code." };
  }

  // Brute-force guard: a 6-digit code has 900k values, so cap wrong guesses
  // per email (and per IP). When the per-email budget is spent, every
  // outstanding code for that email is cancelled in the database, so the
  // limit holds even across server instances.
  const { ip: verifyIp } = await reqMeta();
  const ipLimit = rateLimit(`otp-verify-ip:${verifyIp}`, 30, 15 * 60 * 1000);
  const emailLimit = rateLimit(`otp-verify:${email}`, 5, 15 * 60 * 1000);
  if (!ipLimit.ok || !emailLimit.ok) {
    await invalidateOtps(email);
    return { step: "email", email, error: "Too many wrong codes. Request a new code." };
  }

  const valid = await verifyOtp(email, code);
  if (!valid) {
    return { step: "code", email, error: "Invalid or expired code. Try again." };
  }
  resetRateLimit(`otp-verify:${email}`);

  // Find or create customer
  let account = await getCustomerAuthByEmail(email);
  if (!account) {
    // Create a guest customer row (no password)
    const r = await sql.run(
      `INSERT INTO customers (email, first_name, last_name, phone) VALUES (?, '', '', NULL) RETURNING id`,
      [email],
    );
    account = { id: Number(r.rows[0].id), email, first_name: "", last_name: "", phone: null, password_hash: null };
  }

  const { ip, ua } = await reqMeta();
  await setSessionCookie(account.id, ip, ua);
  await logAudit({
    user_id: null,
    action: "customer_otp_signin",
    entity: "customer",
    entity_id: String(account.id),
  });
  redirect(safeNextPath(next || "/account"));
}
