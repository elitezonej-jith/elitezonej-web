import "server-only";
// Live-DB catalogue list in the legacy `Product` shape every browsing UI
// already consumes. Reuses the proven adapter (product-for-page.ts) so no
// render/filter logic changes anywhere — only the data source becomes the DB.

import { listProducts, type ListFilter, type StorefrontProduct } from "./products";
import { adaptDbProduct } from "./product-for-page";
import { getStockMap } from "./inventory";
import { getTagsForProducts } from "../admin/repos/product-filter-values";
import {
  PRODUCTS as STATIC_PRODUCTS,
  type Product as LegacyProduct,
} from "../products";
import {
  COLLECTION_PAGE_SIZE,
  type CollectionFilterDef,
  type CollectionQuery,
} from "./catalogue-query";
import { sql } from "../admin/db";
import type { ProductRow } from "../admin/types";
import { getMetaForSlugs, emptyMeta } from "../admin/repos/product-meta";
import { listImagesForSlugs, fallbackImages, thumbnailFromImages } from "../admin/repos/product-images";

// Preserve the static catalogue's array order — that is the storefront's
// historical default ("newest") ordering. Keeping it identical guarantees the
// pre-DB and post-DB browse views are byte-for-byte the same on a fresh seed.
// Slugs absent from the static array sort after, by name.
const STATIC_INDEX = new Map(STATIC_PRODUCTS.map((p, i) => [p.slug, i] as const));

export async function listProductsForPage(filter?: ListFilter): Promise<LegacyProduct[]> {
  const oosBySlug = await getStockMap();
  const out = (await listProducts(filter)).map((p) => {
    const legacy = adaptDbProduct(p);
    // Overlay DB-accurate out-of-stock onto the legacy sizes[] "-oos"
    // convention the catalogue UI already filters/renders on. Only authoritative
    // when the product has inventory rows; otherwise keep the seeded sizes.
    const oos = oosBySlug.get(legacy.slug);
    if (oos && oos.size && Array.isArray(legacy.sizes) && legacy.sizes.length) {
      legacy.sizes = legacy.sizes.map((s) => {
        const base = s.replace(/-oos$/, "");
        return oos.has(base) ? `${base}-oos` : base;
      });
    }
    return legacy;
  });
  // Batch-load filter tags from product_filter_values
  const slugs = out.map(p => p.slug);
  const tagsMap = await getTagsForProducts(slugs);
  for (const p of out) {
    const tags = tagsMap.get(p.slug) || [];
    if (tags.length) {
      const grouped: Record<string, string[]> = {};
      for (const t of tags) {
        if (!grouped[t.field_key]) grouped[t.field_key] = [];
        grouped[t.field_key].push(t.value.toLowerCase());
      }
      p.filterTags = grouped;
    }
  }

  out.sort((a, b) => {
    const ai = STATIC_INDEX.get(a.slug) ?? Number.MAX_SAFE_INTEGER;
    const bi = STATIC_INDEX.get(b.slug) ?? Number.MAX_SAFE_INTEGER;
    return ai !== bi ? ai - bi : a.name.localeCompare(b.name);
  });
  return out;
}

// ── Server-side paginated listing for /collection ─────────────────────────
// Filtering, sorting, counting and LIMIT/OFFSET all run in Postgres, then only
// the requested page (COLLECTION_PAGE_SIZE rows) is decorated and sent to the
// browser. The WHERE/ORDER BY below reproduce, rule for rule, what the old
// CollectionClient did in the browser over the full catalogue:
//   view (`c`)   fabrics → kind='fabric'; everything else excludes fabrics and
//                then: accessories → category; men/women → gender and not
//                accessories; festive → occasion 'Festive'; new → badge 'New';
//                sale → non-zero sale_price; premium → product_meta.is_premium;
//                all → no-op; anything else → category = c
//   sub          products.sub = sub OR products.category = sub
//   DB filters   OR within a filter, AND across filters. Size: any size
//                (minus "-oos") matches. Others: a product's own
//                product_filter_values tags for that field_key decide when it
//                has any; otherwise the legacy column, case-insensitive
//                "either contains the other" match.
//   price        on COALESCE(sale_price, price) — what the customer pays
//   sort         newest = created_at DESC; price-asc/desc on effective price;
//                ties keep the historical static-catalogue order, then name,
//                then slug (a total order, so pages never overlap or skip).

export type CollectionPage = {
  items: LegacyProduct[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

const STATIC_SLUG_ORDER = STATIC_PRODUCTS.map((p) => p.slug);

// Legacy-`Product` key → SQL expression, for the untagged-product fallback in
// DB filters (the old client read `product[field_key]` off the legacy shape).
// Keys with no DB column (e.g. `color`, static-only) match nothing, exactly as
// the old `typeof val !== "string"` guard did.
const FALLBACK_COLUMN: Record<string, string> = {
  fit: "p.fit",
  fabric: "p.fabric",
  occasion: "p.occasion",
  gender: "p.gender",
  category: "p.category",
  sub: "p.sub",
  cat: "p.cat",
  catLink: "p.cat_link",
  line: "p.line",
  note: "p.note",
  badge: "p.badge",
  name: "p.name",
  slug: "p.slug",
  description: "p.description",
  sizeGuide: "p.size_guide",
  shortDescription: "m.short_description",
  kind: "(CASE WHEN p.kind = 'fabric' THEN 'fabric' END)",
};

const EFFECTIVE_PRICE = "COALESCE(p.sale_price, p.price)";

function buildWhere(q: CollectionQuery, filters: CollectionFilterDef[]): { where: string; params: unknown[] } {
  const where: string[] = ["p.status = 'active'"];
  const params: unknown[] = [];

  if (q.cat === "fabrics") {
    where.push("p.kind = 'fabric'");
  } else {
    where.push("p.kind <> 'fabric'");
    switch (q.cat) {
      case "accessories": where.push("p.category = 'accessories'"); break;
      case "men":
      case "women":
        where.push("p.gender = ? AND p.category <> 'accessories'");
        params.push(q.cat);
        break;
      case "festive": where.push("p.occasion = 'Festive'"); break;
      case "new": where.push("p.badge = 'New'"); break;
      case "sale": where.push("(p.sale_price IS NOT NULL AND p.sale_price <> 0)"); break;
      case "premium": where.push("COALESCE(m.is_premium, 0) = 1"); break;
      case "all": break;
      default:
        where.push("p.category = ?");
        params.push(q.cat);
    }
  }
  if (q.sub) {
    where.push("(p.sub = ? OR p.category = ?)");
    params.push(q.sub, q.sub);
  }

  if (q.cat !== "fabrics") {
    for (const f of filters) {
      const sel = q.selected[f.field_key];
      if (!sel?.length) continue;
      const lower = sel.map((s) => s.toLowerCase());
      if (f.field_key === "sizes_json") {
        where.push(
          `EXISTS (SELECT 1 FROM jsonb_array_elements_text(
             CASE WHEN jsonb_typeof(p.sizes_json::jsonb) = 'array' THEN p.sizes_json::jsonb ELSE '[]'::jsonb END
           ) AS s(v) WHERE lower(replace(s.v, '-oos', '')) = ANY(?::text[]))`,
        );
        params.push(lower);
      } else {
        const col = FALLBACK_COLUMN[f.field_key] ?? "NULL::text";
        where.push(
          `(CASE WHEN EXISTS (
               SELECT 1 FROM product_filter_values pf
               JOIN category_filters cf ON cf.id = pf.filter_id
               WHERE pf.product_slug = p.slug AND cf.field_key = ?)
             THEN EXISTS (
               SELECT 1 FROM product_filter_values pf
               JOIN category_filters cf ON cf.id = pf.filter_id
               JOIN filter_options fo ON fo.id = pf.option_id
               WHERE pf.product_slug = p.slug AND cf.field_key = ? AND lower(fo.value) = ANY(?::text[]))
             ELSE (${col} <> '' AND EXISTS (
               SELECT 1 FROM unnest(?::text[]) AS sv(v)
               WHERE strpos(lower(${col}), sv.v) > 0 OR strpos(sv.v, lower(${col})) > 0))
           END)`,
        );
        params.push(f.field_key, f.field_key, lower, lower);
      }
    }
  }

  if (q.min !== null) { where.push(`${EFFECTIVE_PRICE} >= ?`); params.push(q.min); }
  if (q.max !== null) { where.push(`${EFFECTIVE_PRICE} <= ?`); params.push(q.max); }

  return { where: where.join(" AND "), params };
}

function orderBy(q: CollectionQuery): string {
  const tie = "array_position(?::text[], p.slug) ASC NULLS LAST, p.name ASC, p.slug ASC";
  if (q.sort === "price-asc") return `${EFFECTIVE_PRICE} ASC, ${tie}`;
  if (q.sort === "price-desc") return `${EFFECTIVE_PRICE} DESC, ${tie}`;
  return `p.created_at DESC, ${tie}`;
}

const FROM = "FROM products p LEFT JOIN product_meta m ON m.product_slug = p.slug";

/** Raw (uncached) count + page query. Exported for direct testing. */
export async function queryCollectionRows(
  q: CollectionQuery,
  filters: CollectionFilterDef[],
): Promise<{ rows: ProductRow[]; total: number; page: number; totalPages: number }> {
  const { where, params } = buildWhere(q, filters);
  const pageSql = `SELECT p.* ${FROM} WHERE ${where} ORDER BY ${orderBy(q)} LIMIT ? OFFSET ?`;
  const fetchPage = (page: number) =>
    sql.all<ProductRow>(pageSql, [...params, STATIC_SLUG_ORDER, COLLECTION_PAGE_SIZE, (page - 1) * COLLECTION_PAGE_SIZE]);

  // Count and the requested page in parallel; only an out-of-range page (rare:
  // stale link / hand-edited URL) costs a second page query.
  const [countRow, firstTry] = await Promise.all([
    sql.get<{ n: number | string }>(`SELECT COUNT(*) AS n ${FROM} WHERE ${where}`, params),
    fetchPage(q.page),
  ]);
  const total = Number(countRow?.n ?? 0);
  const totalPages = Math.max(1, Math.ceil(total / COLLECTION_PAGE_SIZE));
  const page = Math.min(q.page, totalPages);
  const rows = page === q.page ? firstTry : await fetchPage(page);
  return { rows, total, page, totalPages };
}

// Mirrors `decorateList` in ./products.ts (not exported there) for just the
// page's rows: one meta query + one images query, same fallbacks.
function isLocalProductUpload(src: string): boolean {
  return src.startsWith("/uploads/products/") || src.startsWith("/admin-uploads/products/");
}

async function hydrate(rows: ProductRow[]): Promise<LegacyProduct[]> {
  if (!rows.length) return [];
  const slugs = rows.map((r) => r.slug);
  const placeholders = slugs.map(() => "?").join(",");
  const [metaMap, imagesMap, oosRows] = await Promise.all([
    getMetaForSlugs(slugs),
    listImagesForSlugs(slugs),
    // Same out-of-stock rule as getStockMap(), scoped to this page's slugs.
    sql.all<{ product_slug: string; size: string }>(
      `SELECT product_slug, size FROM inventory
       WHERE product_slug IN (${placeholders}) AND (oos_flag = 1 OR stock <= 0)`,
      slugs,
    ),
  ]);
  const oosBySlug = new Map<string, Set<string>>();
  for (const r of oosRows) {
    let set = oosBySlug.get(r.product_slug);
    if (!set) oosBySlug.set(r.product_slug, (set = new Set()));
    set.add(r.size);
  }

  return rows.map((r) => {
    const imgRows = imagesMap.get(r.slug) ?? [];
    const dbImages = imgRows.map((i) => i.image_path);
    const fallback = fallbackImages(r.slug);
    const hasOnlyLocalUploads = dbImages.length > 0 && dbImages.every(isLocalProductUpload);
    const images = hasOnlyLocalUploads && fallback.length > 0 ? fallback : dbImages.length ? dbImages : fallback;
    const sp: StorefrontProduct = {
      ...r,
      sizes: JSON.parse(r.sizes_json) as string[],
      features: JSON.parse(r.features_json) as string[],
      spec: JSON.parse(r.spec_json) as [string, string][],
      meta: metaMap.get(r.slug) ?? emptyMeta(r.slug),
      images,
      thumbnail: thumbnailFromImages(imgRows) ?? images[0] ?? null,
    };
    const legacy = adaptDbProduct(sp);
    const oos = oosBySlug.get(legacy.slug);
    if (oos && oos.size && Array.isArray(legacy.sizes) && legacy.sizes.length) {
      legacy.sizes = legacy.sizes.map((s) => {
        const base = s.replace(/-oos$/, "");
        return oos.has(base) ? `${base}-oos` : base;
      });
    }
    return legacy;
  });
}

/**
 * One page of the /collection listing. `filters` are the DB filters shown for
 * this view; only their selected values (already validated by
 * parseCollectionQuery) are applied. Uncached on purpose: the page is
 * force-dynamic and each distinct filter combination would otherwise be its
 * own cache entry.
 */
export async function listCollectionPage(
  q: CollectionQuery,
  filters: CollectionFilterDef[],
): Promise<CollectionPage> {
  const { rows, total, page, totalPages } = await queryCollectionRows(q, filters);
  return { items: await hydrate(rows), total, page, pageSize: COLLECTION_PAGE_SIZE, totalPages };
}
