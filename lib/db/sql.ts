import "server-only";
import postgres from "postgres";

/**
 * Async Postgres data layer — the app's only database driver. Imported by
 * `lib/admin/db.ts`, which every repo goes through.
 *
 * Verbs: `get` (first row), `all` (rows), `run` (writes; `count` = affected
 * rows), `tx` (atomic transaction).
 */

let client: postgres.Sql | null = null;

function db(): postgres.Sql {
  if (client) return client;
  const url = process.env.DATABASE_URL;
  if (!url) {
    throw new Error(
      "DATABASE_URL is not set. Point it at a PostgreSQL database " +
        "(pooled URL in production) and run `npm run db:migrate`.",
    );
  }
  // Small default pool: serverless instances are reused and a hosted pooler
  // (Neon / PgBouncer) fans out. On a single long-running server, raise
  // DATABASE_POOL_MAX (e.g. 10).
  client = postgres(url, {
    max: Number(process.env.DATABASE_POOL_MAX ?? 3),
    idle_timeout: 20,
    connect_timeout: 10,
    prepare: false, // transaction-mode pooler (PgBouncer) — no session prepared stmts
    // Business time zone on every host (Neon defaults to UTC, a local Postgres
    // to the machine's zone). Naive "YYYY-MM-DDTHH:mm" values from console
    // forms are read as India time, and CAST(ts AS TEXT) day buckets are IST
    // days. Stored values stay absolute (timestamptz). See lib/time.ts.
    connection: { TimeZone: "Asia/Kolkata" },
    types: { timestamp: TIMESTAMP_AS_ISO },
  });
  return client;
}

/**
 * Timestamps come back as ISO-8601 strings ("2026-12-11T10:00:00.000Z"), not
 * JS `Date`s. Every repo type declares them as `string`, and UI code calls
 * string methods on them (`.replace`, `.slice`, `.localeCompare`); with
 * postgres.js's default `Date` those calls crashed pages at runtime.
 * Covers timestamptz (1184) and timestamp (1114). Values a JS Date cannot
 * hold (e.g. 'infinity') are passed through as the raw text.
 */
const TIMESTAMP_AS_ISO = {
  to: 1184,
  from: [1184, 1114],
  serialize: (x: unknown) => (x instanceof Date ? x.toISOString() : String(x)),
  parse: (x: string): string => {
    const s = x.replace(" ", "T");
    const withZone = /([zZ]|[+-]\d\d(:?\d\d)?)$/.test(s) ? s.replace(/([+-]\d\d)$/, "$1:00") : `${s}Z`;
    const d = new Date(withZone);
    return Number.isNaN(d.getTime()) ? x : d.toISOString();
  },
};

/**
 * Rewrites positional `?` placeholders to Postgres `$n`,
 * skipping `?` inside single-quoted string literals. Our repo SQL uses only
 * positional `?` (verified: no literal `?` in any statement), so this is
 * safe; new SQL must keep that invariant.
 */
export function toPg(text: string): string {
  let out = "";
  let i = 0;
  let n = 0;
  let inStr = false;
  for (const ch of text) {
    if (ch === "'") inStr = !inStr;
    if (ch === "?" && !inStr) {
      n += 1;
      out += `$${n}`;
    } else {
      out += ch;
    }
    i += 1;
  }
  return out;
}

type Params = readonly unknown[];

export const sql = {
  async get<T = Record<string, unknown>>(text: string, params: Params = []): Promise<T | null> {
    const rows = await db().unsafe(toPg(text), params as unknown as never[]);
    return (rows[0] as T) ?? null;
  },

  async all<T = Record<string, unknown>>(text: string, params: Params = []): Promise<T[]> {
    const rows = await db().unsafe(toPg(text), params as unknown as never[]);
    return rows as unknown as T[];
  },

  /** INSERT/UPDATE/DELETE. Append `RETURNING id` to get
   *  the new row id; `count` is the number of affected rows. */
  async run(
    text: string,
    params: Params = [],
  ): Promise<{ count: number; rows: Record<string, unknown>[] }> {
    const res = await db().unsafe(toPg(text), params as unknown as never[]);
    return { count: res.count ?? res.length, rows: res as unknown as Record<string, unknown>[] };
  },

  /** Single atomic transaction:
   *  throwing inside `fn` rolls everything back. */
  async tx<T>(fn: (t: postgres.TransactionSql) => Promise<T>): Promise<T> {
    return db().begin(fn) as Promise<T>;
  },
};

export async function closeDb(): Promise<void> {
  if (client) {
    await client.end({ timeout: 5 });
    client = null;
  }
}
