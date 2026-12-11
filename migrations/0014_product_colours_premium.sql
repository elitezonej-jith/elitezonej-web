-- 0014_product_colours_premium — schema the app already uses but that no
-- earlier Postgres migration created (it only ever existed in the removed
-- SQLite schema files):
--   * product_colours            — tailored-product colour variants
--                                  (lib/admin/repos/product-colours.ts, PDP)
--   * product_images.colour_id   — image → colour mapping for the PDP gallery
--   * product_meta.is_premium    — "Premium" collection flag (console + /premium)
-- Idempotent (IF NOT EXISTS everywhere) so it is safe on a database where any
-- of these were added by hand.

BEGIN;

CREATE TABLE IF NOT EXISTS product_colours (
  id           BIGINT GENERATED ALWAYS AS IDENTITY PRIMARY KEY,
  product_slug TEXT NOT NULL REFERENCES products(slug) ON DELETE CASCADE,
  name         TEXT NOT NULL,
  hex          TEXT NOT NULL DEFAULT '#000000',
  sort_order   INTEGER NOT NULL DEFAULT 0,
  is_default   INTEGER NOT NULL DEFAULT 0
);
CREATE INDEX IF NOT EXISTS idx_product_colours_slug ON product_colours(product_slug);

ALTER TABLE product_images
  ADD COLUMN IF NOT EXISTS colour_id BIGINT REFERENCES product_colours(id) ON DELETE SET NULL;

ALTER TABLE product_meta
  ADD COLUMN IF NOT EXISTS is_premium INTEGER NOT NULL DEFAULT 0;

INSERT INTO schema_migrations (version) VALUES ('0014_product_colours_premium')
ON CONFLICT (version) DO NOTHING;

COMMIT;
