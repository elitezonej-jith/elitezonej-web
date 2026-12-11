import "server-only";
import { sql as pgSql, toPg } from "../db/sql";

/**
 * Data access entry point. PostgreSQL is the ONLY database: there is no
 * SQLite / in-memory fallback. Schema lives in `migrations/*.sql` (applied by
 * `npm run db:migrate`); baseline data and the first owner account come from
 * `npm run db:seed` or the one-time `/studio/setup` page. Nothing here creates
 * tables or users at request time.
 *
 * Repos write SQL with positional `?` placeholders; `toPg` rewrites them to
 * `$n`. Inserts that need the new id MUST use `… RETURNING id`.
 */

type Params = readonly unknown[];

export interface SqlClient {
  get<T = Record<string, unknown>>(text: string, params?: Params): Promise<T | null>;
  all<T = Record<string, unknown>>(text: string, params?: Params): Promise<T[]>;
  run(
    text: string,
    params?: Params,
  ): Promise<{ count: number; rows: Record<string, unknown>[] }>;
  tx<T>(fn: (t: SqlClient) => Promise<T>): Promise<T>;
}

// `pgSql.tx` hands the callback a postgres.js TransactionSql (tagged-template),
// not a SqlClient. Adapt that handle so repo transaction bodies use the same
// get/all/run verbs — same `toPg` (?→$n) rewrite as the non-tx path.
export const sql: SqlClient = {
  get: pgSql.get,
  all: pgSql.all,
  run: pgSql.run,
  tx<T>(fn: (t: SqlClient) => Promise<T>): Promise<T> {
    return pgSql.tx(async (t) => {
      const txClient: SqlClient = {
        async get<R = Record<string, unknown>>(text: string, params: Params = []) {
          const rows = await t.unsafe(toPg(text), params as unknown as never[]);
          return ((rows[0] as R) ?? null) as R | null;
        },
        async all<R = Record<string, unknown>>(text: string, params: Params = []) {
          const rows = await t.unsafe(toPg(text), params as unknown as never[]);
          return rows as unknown as R[];
        },
        async run(text: string, params: Params = []) {
          const res = await t.unsafe(toPg(text), params as unknown as never[]);
          return {
            count: res.count ?? res.length,
            rows: res as unknown as Record<string, unknown>[],
          };
        },
        tx() {
          // Postgres.js does support savepoints, but the repo layer never
          // nests sql.tx — fail loud rather than silently flatten.
          throw new Error("Nested sql.tx() is not supported.");
        },
      };
      return fn(txClient);
    });
  },
};

/**
 * Durable persistence gate — the condition under which live money may be
 * taken. True iff a fresh connectivity probe confirms the migrated schema is
 * reachable. Fail-closed by construction: no DATABASE_URL, an unreachable
 * database, or a missing migration table all return `false`, so
 * `createProviderOrder` refuses rather than accept money it cannot durably
 * record. Probed per call (not cached) so a DB that goes down mid-life
 * immediately re-closes the gate.
 */
export async function isDurablePersistence(): Promise<boolean> {
  try {
    await pgSql.get("SELECT 1");
    const m = await pgSql.get<{ n: number | string }>(
      "SELECT count(*) AS n FROM schema_migrations",
    );
    return Number(m?.n ?? 0) >= 1;
  } catch {
    return false;
  }
}
