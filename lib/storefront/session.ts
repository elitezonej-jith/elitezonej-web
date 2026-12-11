import "server-only";
import { cookies } from "next/headers";
import { redirect } from "next/navigation";
import { CUSTOMER_SESSION_COOKIE, resolveCustomer, type SessionCustomer } from "./auth";
import {
  getCustomerPasswordHash,
  getCustomerSessionAgeSeconds,
} from "../admin/repos/customer-auth";

export async function getCurrentCustomer(): Promise<SessionCustomer | null> {
  const c = await cookies();
  return resolveCustomer(c.get(CUSTOMER_SESSION_COOKIE)?.value);
}

export async function requireCustomer(redirectTo = "/login"): Promise<SessionCustomer> {
  const customer = await getCurrentCustomer();
  if (!customer) redirect(redirectTo);
  return customer;
}

/** The raw session id from the customer's cookie (server-side only), or null.
 *  Callers must still validate it — use with requireCustomer(). */
export async function getCurrentCustomerSessionId(): Promise<string | null> {
  const c = await cookies();
  return c.get(CUSTOMER_SESSION_COOKIE)?.value || null;
}

/** A password-less customer may set a password only from a session created
 *  this recently, i.e. right after proving their email (code / Google). */
export const PASSWORD_SET_MAX_SESSION_AGE_SEC = 15 * 60;

/** What the account page's password section should offer:
 *  "change" — has a password (current one required);
 *  "set"    — no password and the session is recent;
 *  "reauth" — no password and the session is too old: sign in again. */
export type PasswordMode = "change" | "set" | "reauth";

export async function getPasswordMode(customerId: number): Promise<PasswordMode> {
  if (await getCustomerPasswordHash(customerId)) return "change";
  const sid = await getCurrentCustomerSessionId();
  if (!sid) return "reauth";
  const age = await getCustomerSessionAgeSeconds(sid, customerId);
  return age !== null && age <= PASSWORD_SET_MAX_SESSION_AGE_SEC ? "set" : "reauth";
}
