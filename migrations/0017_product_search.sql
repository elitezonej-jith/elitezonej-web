-- 0017_product_search — server-side storefront search (replaces the ~450 KB
-- client-side index). Read by lib/storefront/search-db.ts.
--
-- product_search is a 1:1 side table (one row per product), not columns on
-- products: products is read with `SELECT *` and the rows are spread into
-- console client components and storefront caches, so a multi-KB tsvector on
-- every row would bloat those payloads. Here nothing changes for existing reads.
--
--   search_vector  weighted tsvector, 'english' config over unaccented text:
--     A  name
--     B  category, sub, cat, gender, fabric, fit, occasion, badge,
--        product_meta.short_description
--     C  line, description, note, features_json, spec_json (raw JSON text: the
--        parser drops the punctuation, and a malformed blob can't error)
--     D  values/labels of the filter options tagged in product_filter_values
--   search_text    unaccented lower-case "name + category/sub/fabric/occasion"
--                  for pg_trgm typo tolerance ("sherwni" -> Sherwani). Its
--                  trigram index covers lower(name) (the name leads the
--                  string), so no separate index on lower(products.name).
--
-- Freshness: triggers call product_search_refresh(slugs), which recomputes and
-- upserts the rows from the current data:
--   * products        AFTER INSERT / UPDATE OF <any source column>
--   * product_meta    AFTER INSERT / DELETE / UPDATE OF short_description
--   * product_filter_values  AFTER INSERT / DELETE / UPDATE
--   * filter_options  AFTER UPDATE OF value, label (relabels tagged products)
-- Nothing touches products.updated_at, so tag edits don't reorder "newest".
-- Deleting a product cascades its product_search row; the cascaded child
-- deletes fire the refresh, which then finds no product and inserts nothing.
--
-- Extensions: pg_trgm and unaccent are "trusted" (PG13+), so the database
-- owner can install them without superuser; both are available on Neon.
-- unaccent() is only STABLE, so ezj_unaccent() is the standard IMMUTABLE
-- wrapper with the dictionary schema-qualified.
-- Idempotent: IF NOT EXISTS / CREATE OR REPLACE / DROP TRIGGER IF EXISTS.

BEGIN;

CREATE EXTENSION IF NOT EXISTS pg_trgm WITH SCHEMA public;
CREATE EXTENSION IF NOT EXISTS unaccent WITH SCHEMA public;

CREATE OR REPLACE FUNCTION ezj_unaccent(text) RETURNS text
LANGUAGE sql IMMUTABLE PARALLEL SAFE STRICT
AS $$ SELECT public.unaccent('public.unaccent'::regdictionary, $1) $$;

CREATE TABLE IF NOT EXISTS product_search (
  product_slug  TEXT PRIMARY KEY REFERENCES products(slug) ON DELETE CASCADE ON UPDATE CASCADE,
  search_vector tsvector NOT NULL,
  search_text   TEXT NOT NULL DEFAULT ''
);

-- Weighted document for one product row (reads product_meta and the filter
-- tags by slug, hence STABLE).
CREATE OR REPLACE FUNCTION product_search_vector(p products) RETURNS tsvector
LANGUAGE sql STABLE
AS $$
  SELECT
      setweight(to_tsvector('english'::regconfig, ezj_unaccent(coalesce(p.name, ''))), 'A')
   || setweight(to_tsvector('english'::regconfig, ezj_unaccent(concat_ws(' ',
        p.category, replace(coalesce(p.sub, ''), '-', ' '), p.cat, p.gender,
        p.fabric, p.fit, p.occasion, p.badge,
        (SELECT m.short_description FROM product_meta m WHERE m.product_slug = p.slug)
      ))), 'B')
   || setweight(to_tsvector('english'::regconfig, ezj_unaccent(concat_ws(' ',
        p.line, p.description, p.note, p.features_json, p.spec_json
      ))), 'C')
   || setweight(to_tsvector('english'::regconfig, ezj_unaccent(coalesce((
        SELECT string_agg(concat_ws(' ', o.value, o.label), ' ')
        FROM product_filter_values v
        JOIN filter_options o ON o.id = v.option_id
        WHERE v.product_slug = p.slug
      ), ''))), 'D')
$$;

CREATE OR REPLACE FUNCTION product_search_text(p products) RETURNS text
LANGUAGE sql STABLE
AS $$
  SELECT lower(ezj_unaccent(concat_ws(' ',
    p.name, p.category, replace(coalesce(p.sub, ''), '-', ' '), p.fabric, p.occasion
  )))
$$;

-- Recompute + upsert the search rows of the given products (missing slugs are
-- skipped, so it is safe to call for a product that is being deleted).
CREATE OR REPLACE FUNCTION product_search_refresh(slugs text[]) RETURNS void
LANGUAGE sql VOLATILE
AS $$
  INSERT INTO product_search (product_slug, search_vector, search_text)
  SELECT p.slug, product_search_vector(p), product_search_text(p)
  FROM products p
  WHERE p.slug = ANY (slugs)
  ON CONFLICT (product_slug) DO UPDATE
    SET search_vector = EXCLUDED.search_vector,
        search_text   = EXCLUDED.search_text
$$;

CREATE OR REPLACE FUNCTION product_search_on_product() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  PERFORM product_search_refresh(ARRAY[NEW.slug]);
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_products_search ON products;
CREATE TRIGGER trg_products_search
  AFTER INSERT OR UPDATE OF slug, name, cat, line, features_json, spec_json, note,
    fit, fabric, occasion, badge, gender, category, sub, description
  ON products
  FOR EACH ROW EXECUTE FUNCTION product_search_on_product();

-- product_meta / product_filter_values: refresh the owning product.
CREATE OR REPLACE FUNCTION product_search_on_child() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF TG_OP = 'DELETE' THEN
    PERFORM product_search_refresh(ARRAY[OLD.product_slug]);
  ELSIF TG_OP = 'UPDATE' THEN
    PERFORM product_search_refresh(ARRAY[OLD.product_slug, NEW.product_slug]);
  ELSE
    PERFORM product_search_refresh(ARRAY[NEW.product_slug]);
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_product_meta_search ON product_meta;
CREATE TRIGGER trg_product_meta_search
  AFTER INSERT OR DELETE OR UPDATE OF product_slug, short_description ON product_meta
  FOR EACH ROW EXECUTE FUNCTION product_search_on_child();

DROP TRIGGER IF EXISTS trg_product_filter_values_search ON product_filter_values;
CREATE TRIGGER trg_product_filter_values_search
  AFTER INSERT OR DELETE OR UPDATE OF product_slug, option_id ON product_filter_values
  FOR EACH ROW EXECUTE FUNCTION product_search_on_child();

-- Renaming a filter option relabels every product tagged with it.
CREATE OR REPLACE FUNCTION product_search_on_filter_option() RETURNS trigger
LANGUAGE plpgsql AS $$
BEGIN
  IF NEW.value IS DISTINCT FROM OLD.value OR NEW.label IS DISTINCT FROM OLD.label THEN
    PERFORM product_search_refresh(ARRAY(
      SELECT v.product_slug FROM product_filter_values v WHERE v.option_id = NEW.id
    ));
  END IF;
  RETURN NULL;
END;
$$;

DROP TRIGGER IF EXISTS trg_filter_options_search ON filter_options;
CREATE TRIGGER trg_filter_options_search
  AFTER UPDATE OF value, label ON filter_options
  FOR EACH ROW EXECUTE FUNCTION product_search_on_filter_option();

-- Query builder used by lib/storefront/search-db.ts: websearch syntax over the
-- whole query, OR'd with "all words but the last AND the last word as a
-- prefix" (so "sherw" and "black tu" match while typing). `pfx` is reduced to
-- letters/digits here again, so nothing else ever reaches to_tsquery's
-- operator syntax. SET client_min_messages silences the NOTICE Postgres raises
-- for stop-word-only input ("the"), which the driver would log per request.
-- IMMUTABLE (every function it calls is): with bound parameters the planner
-- folds it to a constant tsquery once per query, so the GIN index condition
-- and the selectivity estimate see the real query, and it is not re-evaluated
-- per row.
CREATE OR REPLACE FUNCTION product_search_query(q text, head text, pfx text) RETURNS tsquery
LANGUAGE sql IMMUTABLE PARALLEL SAFE
SET client_min_messages = warning
AS $$
  SELECT websearch_to_tsquery('english'::regconfig, ezj_unaccent(coalesce(q, '')))
      || CASE
           WHEN w = '' THEN ''::tsquery
           ELSE websearch_to_tsquery('english'::regconfig, ezj_unaccent(coalesce(head, '')))
             && to_tsquery('simple'::regconfig, w || ':*')
         END
  FROM (
    SELECT regexp_replace(lower(ezj_unaccent(coalesce(pfx, ''))), '[^[:alnum:]]', '', 'g') AS w
  ) s
$$;

-- Backfill every product (also repairs drift if re-run by hand).
SELECT product_search_refresh(ARRAY(SELECT slug FROM products));

CREATE INDEX IF NOT EXISTS idx_product_search_vector
  ON product_search USING gin (search_vector);
CREATE INDEX IF NOT EXISTS idx_product_search_text_trgm
  ON product_search USING gin (search_text gin_trgm_ops);

INSERT INTO schema_migrations (version) VALUES ('0017_product_search')
ON CONFLICT (version) DO NOTHING;

COMMIT;
