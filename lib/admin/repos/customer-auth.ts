import "server-only";
import { sql } from "../db";
import type { Customer } from "../types";

export type CustomerAuthRow = {
  id: number;
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  password_hash: string | null;
};

export async function getCustomerAuthByEmail(email: string): Promise<CustomerAuthRow | null> {
  return sql.get<CustomerAuthRow>(
    "SELECT id, email, first_name, last_name, phone, password_hash FROM customers WHERE email = ?",
    [email.toLowerCase()],
  );
}

/**
 * Creates a new customer account. Returns the customer id.
 * Throws ACCOUNT_EXISTS if the email already has a password or a linked
 * Google account, and GUEST_EXISTS if a password-less row exists (created by
 * a guest checkout or an email-code sign-in). A guest row is NOT upgraded in
 * place: that would let anyone who knows a customer's email set a password
 * and read their orders. The owner of the address proves it by signing in
 * with an email code or Google instead.
 */
export async function createAccount(input: {
  email: string;
  first_name: string;
  last_name: string;
  phone: string | null;
  password_hash: string;
}): Promise<number> {
  const email = input.email.toLowerCase();
  const existing = await sql.get<{
    id: number | string;
    password_hash: string | null;
    google_uid: string | null;
  }>(
    "SELECT id, password_hash, google_uid FROM customers WHERE email = ?",
    [email],
  );

  if (existing) {
    if (existing.password_hash || existing.google_uid) throw new Error("ACCOUNT_EXISTS");
    throw new Error("GUEST_EXISTS");
  }

  const r = await sql.run(
    `INSERT INTO customers (email, first_name, last_name, phone, password_hash)
     VALUES (?, ?, ?, ?, ?)
     RETURNING id`,
    [email, input.first_name, input.last_name, input.phone, input.password_hash],
  );
  return Number(r.rows[0].id);
}

export async function setCustomerPassword(id: number, hash: string): Promise<void> {
  await sql.run("UPDATE customers SET password_hash = ? WHERE id = ?", [hash, id]);
}

export async function createCustomerSession(
  customerId: number,
  ip: string | null,
  ua: string | null,
  sessionId: string,
  expiresAtIso: string,
): Promise<void> {
  await sql.run(
    `INSERT INTO customer_sessions (id, customer_id, expires_at, ip, ua) VALUES (?, ?, ?, ?, ?)`,
    [sessionId, customerId, expiresAtIso, ip, ua],
  );
}

export type SessionCustomer = Omit<Customer, "total_orders" | "total_spent"> & {
  total_orders: number;
  total_spent: number;
};

export async function getCustomerBySession(
  sessionId: string,
): Promise<SessionCustomer | null> {
  const row = await sql.get<SessionCustomer & { expires_at: string }>(
    `SELECT c.id, c.email, c.first_name, c.last_name, c.phone, c.city,
            c.total_orders, c.total_spent, c.created_at, s.expires_at
     FROM customer_sessions s JOIN customers c ON c.id = s.customer_id
     WHERE s.id = ?`,
    [sessionId],
  );
  if (!row) return null;
  if (new Date(row.expires_at).getTime() < Date.now()) {
    await sql.run("DELETE FROM customer_sessions WHERE id = ?", [sessionId]);
    return null;
  }
  const { expires_at: _omit, ...customer } = row;
  void _omit;
  // total_orders/total_spent are integer columns; Postgres returns them as
  // strings — coerce so the typed number contract holds on both drivers.
  return {
    ...customer,
    total_orders: Number(customer.total_orders),
    total_spent: Number(customer.total_spent),
  };
}

export async function destroyCustomerSession(sessionId: string): Promise<void> {
  await sql.run("DELETE FROM customer_sessions WHERE id = ?", [sessionId]);
}

export async function purgeExpiredCustomerSessions(): Promise<void> {
  await sql.run("DELETE FROM customer_sessions WHERE expires_at < CURRENT_TIMESTAMP");
}

// ── Password set / change (account page) ─────────────────────────────────

/** The customer's password hash, or null when they have none (guest, email
 *  code or Google only). Server-side only — never send this to the client. */
export async function getCustomerPasswordHash(customerId: number): Promise<string | null> {
  const row = await sql.get<{ password_hash: string | null }>(
    "SELECT password_hash FROM customers WHERE id = ?",
    [customerId],
  );
  return row?.password_hash ?? null;
}

/**
 * Age in whole seconds of a live session that belongs to `customerId`, or
 * null if the session is unknown, expired or someone else's. Measured with
 * the database clock (created_at is set by the database), so app/DB clock
 * skew can't widen the "recent sign-in" window.
 */
export async function getCustomerSessionAgeSeconds(
  sessionId: string,
  customerId: number,
): Promise<number | null> {
  const row = await sql.get<{ age: number | string | null }>(
    `SELECT EXTRACT(EPOCH FROM (now() - created_at)) AS age
     FROM customer_sessions
     WHERE id = ? AND customer_id = ? AND expires_at > now()`,
    [sessionId, customerId],
  );
  if (!row || row.age === null) return null;
  const age = Number(row.age);
  return Number.isFinite(age) ? Math.max(0, Math.floor(age)) : null;
}

/**
 * Sets a password only if the customer has none yet (compare-and-set), so a
 * stale "set a password" form can never overwrite an existing password.
 * Returns true when the row was updated.
 */
export async function setCustomerPasswordIfUnset(customerId: number, hash: string): Promise<boolean> {
  const r = await sql.run(
    "UPDATE customers SET password_hash = ? WHERE id = ? AND password_hash IS NULL",
    [hash, customerId],
  );
  return r.count === 1;
}

/**
 * Replaces the password only if it is still `expectedOldHash` (compare-and-
 * set), so two concurrent changes can't both win. Returns true on update.
 */
export async function replaceCustomerPassword(
  customerId: number,
  expectedOldHash: string,
  newHash: string,
): Promise<boolean> {
  const r = await sql.run(
    "UPDATE customers SET password_hash = ? WHERE id = ? AND password_hash = ?",
    [newHash, customerId, expectedOldHash],
  );
  return r.count === 1;
}

/** Signs the customer out everywhere except `keepSessionId` (the session
 *  making the change). Returns how many sessions were revoked. */
export async function revokeOtherCustomerSessions(
  customerId: number,
  keepSessionId: string,
): Promise<number> {
  const r = await sql.run(
    "DELETE FROM customer_sessions WHERE customer_id = ? AND id <> ?",
    [customerId, keepSessionId],
  );
  return r.count;
}
