import "server-only";
import { sql } from "../db";

/**
 * Google sign-in persistence (migrations/0015_customer_google_auth.sql).
 *
 * `google_uid` is the Google account's stable subject id. Callers must only
 * pass identities that came out of a verified Firebase ID token — these
 * functions trust their inputs.
 */

export type GoogleIdentity = {
  /** Google subject id (stable per Google account). */
  googleUid: string;
  /** Google-verified email, any case — lower-cased here. */
  email: string;
  firstName: string;
  lastName: string;
};

export type GoogleSignInResult =
  | { ok: true; customerId: number; outcome: "signed_in" | "linked" | "created" }
  /** The email's customer is already linked to a *different* Google account. */
  | { ok: false; reason: "LINKED_TO_OTHER_GOOGLE_ACCOUNT" };

type Row = { id: number | string; google_uid: string | null };

async function findByGoogleUid(googleUid: string): Promise<Row | null> {
  return sql.get<Row>("SELECT id, google_uid FROM customers WHERE google_uid = ?", [googleUid]);
}

async function findByEmail(email: string): Promise<Row | null> {
  return sql.get<Row>("SELECT id, google_uid FROM customers WHERE email = ?", [email]);
}

/**
 * Account-linking policy:
 *   1. a customer already linked to this Google account  → sign in;
 *   2. else a customer with the same (lower-cased) email → link + sign in
 *      (Google has verified the caller owns the address), unless that row is
 *      already linked to a different Google account → refuse;
 *   3. else create a password-less customer → sign in.
 * Concurrent first sign-ins are handled by the UNIQUE constraints on
 * `email` / `google_uid`: the loser of a race re-reads and resolves via 1/2.
 */
export async function signInOrCreateGoogleCustomer(
  identity: GoogleIdentity,
): Promise<GoogleSignInResult> {
  const email = identity.email.trim().toLowerCase();

  for (let attempt = 0; attempt < 2; attempt++) {
    const byUid = await findByGoogleUid(identity.googleUid);
    if (byUid) return { ok: true, customerId: Number(byUid.id), outcome: "signed_in" };

    const byEmail = await findByEmail(email);
    if (byEmail) {
      if (byEmail.google_uid && byEmail.google_uid !== identity.googleUid) {
        return { ok: false, reason: "LINKED_TO_OTHER_GOOGLE_ACCOUNT" };
      }
      // Only link a row that is still unlinked; if a parallel request linked
      // it first, loop and re-read.
      const linked = await sql.run(
        "UPDATE customers SET google_uid = ? WHERE id = ? AND google_uid IS NULL",
        [identity.googleUid, byEmail.id],
      ).catch((err: unknown) => {
        if (isUniqueViolation(err)) return { count: 0, rows: [] };
        throw err;
      });
      if (linked.count === 1) {
        // Fill in a name only where the row has none (e.g. OTP-created rows).
        await sql.run(
          `UPDATE customers
              SET first_name = CASE WHEN first_name = '' THEN ? ELSE first_name END,
                  last_name  = CASE WHEN last_name  = '' THEN ? ELSE last_name  END
            WHERE id = ?`,
          [identity.firstName, identity.lastName, byEmail.id],
        );
        return { ok: true, customerId: Number(byEmail.id), outcome: "linked" };
      }
      continue;
    }

    const created = await sql.run(
      `INSERT INTO customers (email, first_name, last_name, phone, password_hash, google_uid)
       VALUES (?, ?, ?, NULL, NULL, ?)
       ON CONFLICT DO NOTHING
       RETURNING id`,
      [email, identity.firstName, identity.lastName, identity.googleUid],
    );
    if (created.rows[0]) {
      return { ok: true, customerId: Number(created.rows[0].id), outcome: "created" };
    }
    // Lost a race on email or google_uid — loop once and re-resolve.
  }

  throw new Error("GOOGLE_SIGNIN_CONFLICT");
}

function isUniqueViolation(err: unknown): boolean {
  return typeof err === "object" && err !== null && (err as { code?: string }).code === "23505";
}
