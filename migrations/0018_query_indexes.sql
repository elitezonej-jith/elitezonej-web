-- 0018_query_indexes — indexes for the queries the app actually runs
-- (audit Dec 2026). All IF NOT EXISTS, so safe to re-run.
--
-- On a large live table, a plain CREATE INDEX briefly blocks writes to that
-- table. At this shop's size that is milliseconds; if a table ever grows to
-- millions of rows, create the index CONCURRENTLY by hand outside a
-- transaction before running this migration.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm;

-- 1. Foreign keys without an index. Postgres does not index FKs itself;
--    without these, joins and every ON DELETE CASCADE / SET NULL on the
--    parent row scan the whole child table.
CREATE INDEX IF NOT EXISTS idx_audit_log_user        ON audit_log (user_id);
CREATE INDEX IF NOT EXISTS idx_bookings_assigned_to  ON bookings (assigned_to);
CREATE INDEX IF NOT EXISTS idx_email_outbox_order    ON email_outbox (order_id);
CREATE INDEX IF NOT EXISTS idx_flash_sales_promo     ON flash_sales (promo_code);
CREATE INDEX IF NOT EXISTS idx_media_assets_uploader ON media_assets (uploaded_by);
CREATE INDEX IF NOT EXISTS idx_product_images_colour ON product_images (colour_id);
CREATE INDEX IF NOT EXISTS idx_product_reviews_cust  ON product_reviews (customer_id);
CREATE INDEX IF NOT EXISTS idx_tasks_created_by      ON tasks (created_by);

-- 2. Checkout and the account page find customers by LOWER(email)
--    (lib/storefront/checkout.ts, lib/admin/repos/customers.ts). The UNIQUE
--    index on email cannot serve a LOWER() lookup.
CREATE INDEX IF NOT EXISTS idx_customers_email_lower ON customers (lower(email));

-- 3. Console order list: filter by status, newest first
--    (lib/admin/repos/orders.ts listOrders).
CREATE INDEX IF NOT EXISTS idx_orders_status_created ON orders (status, created_at DESC);

-- 4. Console search boxes use LIKE '%term%', which a B-tree cannot serve.
--    Trigram GIN indexes can (orders / customers / bookings / products / media).
--    Every column in an OR'd search needs its own index, or Postgres falls
--    back to a full scan.
CREATE INDEX IF NOT EXISTS idx_orders_id_trgm          ON orders    USING gin (id gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_email_trgm    ON customers USING gin (email gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_first_trgm    ON customers USING gin (first_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_customers_last_trgm     ON customers USING gin (last_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bookings_first_trgm     ON bookings  USING gin (first_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bookings_last_trgm      ON bookings  USING gin (last_name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bookings_email_trgm     ON bookings  USING gin (email gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_bookings_phone_trgm     ON bookings  USING gin (phone gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_name_trgm      ON products  USING gin (name gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_slug_trgm      ON products  USING gin (slug gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_products_cat_trgm       ON products  USING gin (cat gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_media_assets_path_trgm  ON media_assets USING gin (path gin_trgm_ops);
CREATE INDEX IF NOT EXISTS idx_media_assets_alt_trgm   ON media_assets USING gin (alt gin_trgm_ops);

-- 5. Storefront listings: active products by gender / category, newest first.
CREATE INDEX IF NOT EXISTS idx_products_active_gender ON products (gender, created_at DESC) WHERE status = 'active';

-- 6. Sweepers that delete expired rows and recent-code lookups.
CREATE INDEX IF NOT EXISTS idx_otp_created ON otp_codes (email, created_at);

INSERT INTO schema_migrations (version) VALUES ('0018_query_indexes')
ON CONFLICT (version) DO NOTHING;

COMMIT;

ANALYZE;
