// URL contract for the /collection listing — parsing, normalising and building
// hrefs. PURE and client-safe (no `server-only`, no DB): the server page parses
// searchParams with it, and the client component builds filter / sort /
// pagination links with the same functions, so both sides always agree.
//
// Param contract (all optional; anything invalid falls back to the default,
// it never throws):
//   c        category view: men | women | fabrics | accessories | festive |
//            new | sale | premium | all | <category slug>      default "men"
//   sub      subcategory slug (matches products.sub OR products.category)
//   <field>  one per DB filter (category_filters.field_key), repeatable:
//            ?fit=Slim&fit=Tailored. The size filter (field_key "sizes_json")
//            is exposed as `size`. Values must match one of the filter's
//            options (case-insensitive) or they are ignored.
//   min/max  price bounds in ₹ on the price actually paid (sale price if set)
//   sort     newest (default, omitted from URLs) | price-asc | price-desc
//   page     1-based page number (omitted for page 1); clamped to range

export const COLLECTION_PAGE_SIZE = 24;

export const COLLECTION_SORTS = ["newest", "price-asc", "price-desc"] as const;
export type CollectionSort = (typeof COLLECTION_SORTS)[number];

export type CollectionFilterOption = { value: string; label: string | null; color_hex: string | null };
export type CollectionFilterDef = {
  name: string;
  field_key: string;
  filter_type: string;
  options: CollectionFilterOption[];
};

export type CollectionQuery = {
  cat: string;
  sub: string;
  sort: CollectionSort;
  page: number;
  min: number | null;
  max: number | null;
  /** field_key → selected option values (canonical option spelling, deduped). */
  selected: Record<string, string[]>;
};

export type RawSearchParams = Record<string, string | string[] | undefined>;

// Names the listing itself owns; a filter field_key that collides gets an
// `f_` prefix so it can never shadow them.
const RESERVED = new Set(["c", "sub", "sort", "page", "min", "max"]);
const MAX_PAGE = 100_000;
const MAX_PRICE = 100_000_000;

/** URL param name for a filter's field_key. */
export function filterParamName(fieldKey: string): string {
  if (fieldKey === "sizes_json") return "size";
  return RESERVED.has(fieldKey) || fieldKey === "size" ? `f_${fieldKey}` : fieldKey;
}

function first(v: string | string[] | undefined): string {
  if (Array.isArray(v)) return v[0] ?? "";
  return v ?? "";
}

function all(v: string | string[] | undefined): string[] {
  if (Array.isArray(v)) return v;
  return v === undefined ? [] : [v];
}

function slugParam(v: string | string[] | undefined): string {
  return first(v).trim().toLowerCase().slice(0, 80);
}

function priceParam(v: string | string[] | undefined): number | null {
  const s = first(v).trim();
  if (!/^\d{1,12}(\.\d+)?$/.test(s)) return null;
  const n = Number(s);
  return Number.isFinite(n) && n <= MAX_PRICE ? n : null;
}

/**
 * Parse searchParams into a normalised query. `filters` are the filters the
 * listing applies for this view (pass [] when DB filters do not apply, e.g. the
 * fabrics view) — unknown params and unknown option values are dropped.
 */
export function parseCollectionQuery(raw: RawSearchParams, filters: CollectionFilterDef[]): CollectionQuery {
  const cat = slugParam(raw.c) || "men";
  const sub = slugParam(raw.sub);
  const sortRaw = first(raw.sort);
  const sort = (COLLECTION_SORTS as readonly string[]).includes(sortRaw) ? (sortRaw as CollectionSort) : "newest";
  const pageRaw = first(raw.page).trim();
  const pageNum = /^\d{1,9}$/.test(pageRaw) ? Number(pageRaw) : 1;
  const page = Math.min(Math.max(pageNum, 1), MAX_PAGE);

  const selected: Record<string, string[]> = {};
  for (const f of filters) {
    const values = all(raw[filterParamName(f.field_key)]);
    if (!values.length) continue;
    const byLower = new Map(f.options.map((o) => [o.value.toLowerCase(), o.value] as const));
    const picked: string[] = [];
    for (const v of values) {
      const canon = byLower.get(v.trim().toLowerCase());
      if (canon !== undefined && !picked.includes(canon)) picked.push(canon);
    }
    if (picked.length) selected[f.field_key] = picked;
  }

  return { cat, sub, sort, page, min: priceParam(raw.min), max: priceParam(raw.max), selected };
}

/** True when filters/price/sort narrow or reorder the base listing. */
export function isRefined(q: CollectionQuery): boolean {
  return q.sort !== "newest" || q.min !== null || q.max !== null || Object.keys(q.selected).length > 0;
}

export function activeFilterCount(q: CollectionQuery): number {
  return Object.values(q.selected).reduce((n, v) => n + v.length, 0) + (q.min !== null ? 1 : 0) + (q.max !== null ? 1 : 0);
}

/** Selected values with one option toggled on/off. */
export function toggleSelected(q: CollectionQuery, fieldKey: string, value: string): Record<string, string[]> {
  const cur = q.selected[fieldKey] ?? [];
  const nextVals = cur.includes(value) ? cur.filter((v) => v !== value) : [...cur, value];
  const next = { ...q.selected };
  if (nextVals.length) next[fieldKey] = nextVals;
  else delete next[fieldKey];
  return next;
}

/**
 * Build a /collection href. Params are emitted in a fixed order so equal
 * queries always produce identical URLs (cache- and crawl-friendly). Any
 * patch that is not just `page` resets to page 1 — a filter/sort change must
 * never land the shopper on a now-out-of-range page.
 */
export function collectionHref(
  q: CollectionQuery,
  patch: Partial<CollectionQuery> = {},
  opts: { filterOrder?: string[]; hash?: string } = {},
): string {
  const next: CollectionQuery = { ...q, ...patch };
  const onlyPage = Object.keys(patch).every((k) => k === "page");
  if (!onlyPage) next.page = patch.page ?? 1;

  const sp = new URLSearchParams();
  sp.set("c", next.cat);
  if (next.sub) sp.set("sub", next.sub);
  const keys = opts.filterOrder
    ? [...opts.filterOrder.filter((k) => k in next.selected), ...Object.keys(next.selected).filter((k) => !opts.filterOrder!.includes(k))]
    : Object.keys(next.selected);
  for (const k of keys) for (const v of next.selected[k] ?? []) sp.append(filterParamName(k), v);
  if (next.min !== null) sp.set("min", String(next.min));
  if (next.max !== null) sp.set("max", String(next.max));
  if (next.sort !== "newest") sp.set("sort", next.sort);
  if (next.page > 1) sp.set("page", String(next.page));
  return `/collection?${sp.toString()}${opts.hash ? `#${opts.hash}` : ""}`;
}
