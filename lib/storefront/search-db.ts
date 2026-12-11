import "server-only";
// Storefront product search in Postgres (migrations/0017_product_search.sql).
// Used by the header search bar (/api/search) and the /search results page.
//
// Ranking, in one statement:
//   1. Full text: product_search_query() = websearch_to_tsquery('english', q)
//      OR (all words but the last AND last word as a prefix), matched against
//      the weighted product_search.search_vector (GIN). Score = ts_rank_cd
//      (A name > B category/attributes > C copy > D filter tags), plus a small
//      trigram word-similarity term so closer name matches win near-ties.
//   2. Typo fallback, only when (1) found nothing: pg_trgm word similarity of
//      the query against search_text (name + category/fabric/occasion; GIN
//      trigram index), e.g. "sherwni" → Sherwani.
//   Ties: name, then slug — a total order, so pages never overlap or skip.
// Only active products. The query text is always a bound parameter.

import { sql } from "../admin/db";
import type { ProductRow } from "../admin/types";
import type { Product as LegacyProduct } from "../products";
import { adaptDbProduct } from "./product-for-page";
import type { StorefrontProduct } from "./products";
import { getMetaForSlugs, emptyMeta } from "../admin/repos/product-meta";
import {
  listImagesForSlugs,
  fallbackImages,
  thumbnailFromImages,
} from "../admin/repos/product-images";
import type { ProductImage } from "../admin/repos/product-images";
import { COLLECTION_PAGE_SIZE } from "./catalogue-query";

export const SEARCH_MAX_QUERY_LENGTH = 100;
const MAX_LIMIT = 50;
const MAX_OFFSET = 10_000;
// Below this the trigram fallback is noise (and can't use the index well).
const MIN_FUZZY_LENGTH = 3;

export type SearchHit = {
  slug: string;
  name: string;
  price: number;
  salePrice: number | null;
  /** Display label, e.g. "Suits · Three-Piece". */
  category: string;
  kind: "tailored" | "fabric";
  /** Original image path (run it through the image loader to resize). */
  thumbnail: string | null;
};

type Prepared = { q: string; head: string; pfx: string | null };

/**
 * Normalise user input. Returns null when there is nothing searchable
 * (empty, whitespace, punctuation only). Caps length, collapses whitespace,
 * strips control characters. The last word becomes the prefix term only
 * while it is still being typed (query ends in a letter/digit).
 */
export function prepareSearchQuery(raw: unknown): Prepared | null {
  if (typeof raw !== "string") return null;
  const q = raw
    .normalize("NFKC")
    .replace(/[\u0000-\u001f\u007f]/g, " ")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, SEARCH_MAX_QUERY_LENGTH)
    .trim();
  if (!/[\p{L}\p{N}]/u.test(q)) return null;
  const m = /[\p{L}\p{N}]+$/u.exec(q);
  const pfx = m && m[0].length >= 2 ? m[0].toLowerCase() : null;
  const head = pfx && m ? q.slice(0, m.index).trim() : q;
  return { q, head, pfx };
}

function clampInt(n: unknown, min: number, max: number, dflt: number): number {
  const v = typeof n === "number" && Number.isFinite(n) ? Math.trunc(n) : dflt;
  return Math.min(Math.max(v, min), max);
}

// `hits` CTE: (slug, rank) for every matching active product. Params, in
// order: q, head, pfx (full-text arm), then q, q (fuzzy arm).
const HITS_CTE = `
WITH fts AS (
  SELECT s.product_slug AS slug,
         ts_rank_cd(s.search_vector, product_search_query(?, ?, ?))
           + 0.01 * word_similarity(lower(ezj_unaccent(?)), s.search_text) AS rank
  FROM product_search s
  JOIN products p ON p.slug = s.product_slug
  WHERE p.status = 'active'
    AND s.search_vector @@ product_search_query(?, ?, ?)
),
fuzzy AS (
  SELECT s.product_slug AS slug,
         word_similarity(lower(ezj_unaccent(?)), s.search_text) AS rank
  FROM product_search s
  JOIN products p ON p.slug = s.product_slug
  WHERE p.status = 'active'
    AND char_length(?::text) >= ${MIN_FUZZY_LENGTH}
    AND NOT EXISTS (SELECT 1 FROM fts)
    AND lower(ezj_unaccent(?)) <% s.search_text
),
hits AS (
  SELECT slug, rank FROM fts
  UNION ALL
  SELECT slug, rank FROM fuzzy
)`;

function hitsParams(p: Prepared): unknown[] {
  return [p.q, p.head, p.pfx, p.q, p.q, p.head, p.pfx, p.q, p.q, p.q];
}

type RankedRow = ProductRow & { search_rank: number | string; search_total: number | string };

/** Raw ranked page of product rows + total match count. Exported for tests. */
export async function searchProductRows(
  raw: unknown,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ rows: ProductRow[]; total: number }> {
  const p = prepareSearchQuery(raw);
  if (!p) return { rows: [], total: 0 };
  const limit = clampInt(opts.limit, 1, MAX_LIMIT, 10);
  const offset = clampInt(opts.offset, 0, MAX_OFFSET, 0);
  const params = hitsParams(p);

  const ranked = await sql.all<RankedRow>(
    `${HITS_CTE}
     SELECT p.*, h.rank AS search_rank, (SELECT COUNT(*) FROM hits) AS search_total
     FROM hits h
     JOIN products p ON p.slug = h.slug
     ORDER BY h.rank DESC, p.name ASC, p.slug ASC
     LIMIT ? OFFSET ?`,
    [...params, limit, offset],
  );

  let total: number;
  if (ranked.length) {
    total = Number(ranked[0].search_total);
  } else if (offset > 0) {
    // Past the end: still report the true total (the page clamps with it).
    const row = await sql.get<{ n: number | string }>(`${HITS_CTE} SELECT COUNT(*) AS n FROM hits`, params);
    total = Number(row?.n ?? 0);
  } else {
    total = 0;
  }
  const rows = ranked.map(({ search_rank: _r, search_total: _t, ...row }) => row as ProductRow);
  return { rows, total };
}

// Same image rule as the catalogue (lib/storefront/catalogue.ts hydrate /
// products.ts decorateList): DB images unless they are only local uploads
// and a /generated fallback exists; thumbnail = flagged image, else first.
function isLocalProductUpload(src: string): boolean {
  return src.startsWith("/uploads/products/") || src.startsWith("/admin-uploads/products/");
}

function resolveImages(slug: string, imgRows: ProductImage[]): { images: string[]; thumbnail: string | null } {
  const dbImages = imgRows.map((i) => i.image_path);
  const fallback = fallbackImages(slug);
  const hasOnlyLocalUploads = dbImages.length > 0 && dbImages.every(isLocalProductUpload);
  const images = hasOnlyLocalUploads && fallback.length > 0 ? fallback : dbImages.length ? dbImages : fallback;
  return { images, thumbnail: thumbnailFromImages(imgRows) ?? images[0] ?? null };
}

/** Compact ranked results for the search-as-you-type suggestions. */
export async function searchProducts(
  q: unknown,
  opts: { limit?: number; offset?: number } = {},
): Promise<{ items: SearchHit[]; total: number }> {
  const { rows, total } = await searchProductRows(q, opts);
  if (!rows.length) return { items: [], total };
  const imagesMap = await listImagesForSlugs(rows.map((r) => r.slug));
  const items = rows.map((r): SearchHit => ({
    slug: r.slug,
    name: r.name,
    price: Number(r.price),
    salePrice: r.sale_price == null ? null : Number(r.sale_price),
    category: r.cat,
    kind: r.kind === "fabric" ? "fabric" : "tailored",
    thumbnail: resolveImages(r.slug, imagesMap.get(r.slug) ?? []).thumbnail,
  }));
  return { items, total };
}

// Decorates one page of rows into the legacy `Product` shape CollectionCards
// renders — same steps as `hydrate` in lib/storefront/catalogue.ts (meta,
// images, live out-of-stock sizes). Kept local because that helper is not
// exported; if it is, this can become a one-line call.
async function decorateRows(rows: ProductRow[]): Promise<LegacyProduct[]> {
  if (!rows.length) return [];
  const slugs = rows.map((r) => r.slug);
  const placeholders = slugs.map(() => "?").join(",");
  const [metaMap, imagesMap, oosRows] = await Promise.all([
    getMetaForSlugs(slugs),
    listImagesForSlugs(slugs),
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
    const { images, thumbnail } = resolveImages(r.slug, imagesMap.get(r.slug) ?? []);
    const sp: StorefrontProduct = {
      ...r,
      sizes: JSON.parse(r.sizes_json) as string[],
      features: JSON.parse(r.features_json) as string[],
      spec: JSON.parse(r.spec_json) as [string, string][],
      meta: metaMap.get(r.slug) ?? emptyMeta(r.slug),
      images,
      thumbnail,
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

export type SearchPage = {
  items: LegacyProduct[];
  total: number;
  page: number;
  pageSize: number;
  totalPages: number;
};

/** One /search results page (same page size and card shape as /collection). */
export async function searchProductPage(q: unknown, requestedPage: number): Promise<SearchPage> {
  const pageSize = COLLECTION_PAGE_SIZE;
  const want = clampInt(requestedPage, 1, Math.floor(MAX_OFFSET / pageSize) + 1, 1);
  let { rows, total } = await searchProductRows(q, { limit: pageSize, offset: (want - 1) * pageSize });
  const totalPages = Math.max(1, Math.ceil(total / pageSize));
  const page = Math.min(want, totalPages);
  if (page !== want && total > 0) {
    // Stale / hand-edited ?page= beyond the end: show the last page.
    ({ rows } = await searchProductRows(q, { limit: pageSize, offset: (page - 1) * pageSize }));
  }
  return { items: await decorateRows(rows), total, page, pageSize, totalPages };
}
