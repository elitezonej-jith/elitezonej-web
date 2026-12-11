-- 0015_customer_google_auth — "Sign in with Google" for storefront customers
-- (app/login/google-actions.ts, lib/admin/repos/customer-google.ts):
--   * customers.google_uid — the Google account's stable subject id ("sub",
--                            from the Firebase ID token's google.com identity).
--                            Nullable: most customers never use Google.
--                            UNIQUE so one Google account maps to at most one
--                            customer (Postgres allows many NULLs).
-- customers.password_hash is already nullable (0001_baseline), so Google-only
-- accounts need no change there; password sign-in rejects a NULL hash.
-- Idempotent (IF NOT EXISTS everywhere) so it is safe to re-run.

BEGIN;

ALTER TABLE customers
  ADD COLUMN IF NOT EXISTS google_uid TEXT;

CREATE UNIQUE INDEX IF NOT EXISTS idx_customers_google_uid
  ON customers(google_uid);

INSERT INTO schema_migrations (version) VALUES ('0015_customer_google_auth')
ON CONFLICT (version) DO NOTHING;

COMMIT;
