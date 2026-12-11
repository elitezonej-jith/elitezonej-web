"use client";
import { useState, useTransition } from "react";
import { useRouter } from "next/navigation";
import Link from "next/link";
import Form from "next/form";
import type { Product } from "@/lib/products";
import { WHATSAPP_LINK } from "@/lib/contact";
import {
  activeFilterCount,
  collectionHref,
  filterParamName,
  toggleSelected,
  type CollectionFilterDef,
  type CollectionQuery,
  type CollectionSort,
} from "@/lib/storefront/catalogue-query";
import Pagination from "../components/storefront/Pagination";
import CollectionCards from "./CollectionCards";
import "../styles/collection.css";

// Anchor the results toolbar so page links land the shopper at the top of
// the grid (works without JS too — it is a plain URL fragment).
const RESULTS_ID = "collection-results";

// Each filter/page change is a navigation that remounts this component (the
// page segment is keyed by its search params). Remember whether the mobile
// filter panel was open so toggling a chip doesn't snap it shut. Module scope
// = per browser tab; the server render always starts closed.
let filterPanelOpen = false;

// Everything here is server-driven: `items` is ONE page, already filtered,
// sorted and paginated in SQL (lib/storefront/catalogue.ts). Filters, price,
// sort and page live in the URL; this component only renders links/forms that
// change it (lib/storefront/catalogue-query.ts builds every href).
export default function CollectionView({
  query,
  items,
  total,
  page,
  totalPages,
  pageSize,
  headTitle,
  headStand,
  parentTitle,
  hasSub,
  filters: dbFilters = [],
}: {
  query: CollectionQuery;
  items: Product[];
  total: number;
  page: number;
  totalPages: number;
  pageSize: number;
  headTitle: string;
  headStand: string;
  parentTitle: string;
  hasSub: boolean;
  filters?: CollectionFilterDef[];
}) {
  const { cat } = query;
  const hasDbFilters = dbFilters.length > 0;
  const isFabricMode = cat === "fabrics";
  const filterOrder = dbFilters.map((f) => f.field_key);
  const href = (patch: Partial<CollectionQuery>, hash?: string) =>
    collectionHref(query, patch, { filterOrder, hash });

  const router = useRouter();
  const [sortPending, startSort] = useTransition();
  // Local echo so the select reflects the choice while the new page loads.
  const [sortValue, setSortValue] = useState<CollectionSort>(query.sort);
  const setSortKey = (value: string) => {
    setSortValue(value as CollectionSort);
    startSort(() => {
      router.push(href({ sort: value as CollectionSort }), { scroll: false });
    });
  };

  // headTitle / headStand / parentTitle / hasSub are resolved server-side
  // (rename-aware via the DB categories overlay) and passed in as props.

  const filterCount = activeFilterCount(query);
  const [filterOpen, setFilterOpenState] = useState(filterPanelOpen);
  const setFilterOpen = (open: boolean) => {
    filterPanelOpen = open;
    setFilterOpenState(open);
  };

  const pageStart = (page - 1) * pageSize;
  const sel = (k: string) => new Set(query.selected[k] ?? []);
  const toggleHref = (k: string, v: string) => href({ selected: toggleSelected(query, k, v) });

  return (
    <>
      <section className="cat-header">
        <div className="crumb t-mono-xs">
          <Link href="/">Home</Link>
          <span className="sep">/</span>
          {hasSub ? (
            <>
              <Link href={`/collection?c=${cat}`}>{parentTitle || cat}</Link>
              <span className="sep">/</span>
              <span>{headTitle}</span>
            </>
          ) : (
            <span>{headTitle}</span>
          )}
        </div>
        <h1>{headTitle}</h1>
        <p className="standfirst">{headStand}</p>
        <div className="signed t-mono-xs">— By the Elite Zone J design team · Spring/Summer 2026</div>
      </section>

      <div className="toolbar" id={RESULTS_ID}>
        <span className="count t-mono-xs" aria-live="polite">{total} piece{total === 1 ? "" : "s"}</span>
        <div className="toolbar-actions">
          {!isFabricMode && hasDbFilters && (
            <button
              type="button"
              className="filter-toggle t-mono-xs"
              aria-expanded={filterOpen}
              aria-controls="collection-filters"
              onClick={() => setFilterOpen(!filterOpen)}
            >
              Filter{filterCount > 0 ? ` (${filterCount})` : ""}
            </button>
          )}
          {/* GET form: works without JS (the noscript button submits it);
              with JS the select navigates immediately. Hidden inputs carry
              the current filters; sort changes always reset to page 1. */}
          <form className="sort" action="/collection" method="get">
            <HiddenQueryInputs query={query} omit="sort" />
            <label htmlFor="collection-sort" className="t-mono-xs" style={{ color: "var(--ink-3)" }}>Sort by</label>
            <select id="collection-sort" name="sort" value={sortValue} onChange={e => setSortKey(e.target.value)}>
              <option value="newest">Newest</option>
              <option value="price-asc">Price · low to high</option>
              <option value="price-desc">Price · high to low</option>
            </select>
            <noscript><button type="submit" className="sort-apply t-mono-xs">Apply</button></noscript>
          </form>
        </div>
      </div>

      <section className={`plp${isFabricMode ? " plp-fabric" : ""}${!hasDbFilters && !isFabricMode ? " plp-no-filters" : ""}`}>
        {!isFabricMode && hasDbFilters && (
          <aside className="filters" id="collection-filters" data-open={filterOpen} aria-label="Filters">
            {dbFilters.filter(f => f.filter_type !== "range").map((f) => (
              f.filter_type === "color" ? (
                <ColorFilterGroup key={f.name} name={f.name} options={f.options} active={sel(f.field_key)} hrefFor={v => toggleHref(f.field_key, v)} />
              ) : f.filter_type === "size" ? (
                <SizeFilterGroup key={f.name} name={f.name} options={f.options} active={sel(f.field_key)} hrefFor={v => toggleHref(f.field_key, v)} />
              ) : (
                <FilterGroup key={f.name} name={f.name} values={f.options.map(o => o.value)} active={sel(f.field_key)} hrefFor={v => toggleHref(f.field_key, v)} />
              )
            ))}
            <div className="filter-group">
              <h4>Price (₹)</h4>
              {/* next/form: a plain GET form without JS, client navigation with it. */}
              <Form action="/collection" scroll={false} prefetch={false} className="price-form" key={`${query.min ?? ""}-${query.max ?? ""}`}>
                <HiddenQueryInputs query={query} omit="price" />
                <div className="price-row">
                  <input
                    type="number"
                    name="min"
                    min={0}
                    inputMode="numeric"
                    placeholder="Min"
                    aria-label="Minimum price"
                    defaultValue={query.min ?? ""}
                  />
                  <input
                    type="number"
                    name="max"
                    min={0}
                    inputMode="numeric"
                    placeholder="Max"
                    aria-label="Maximum price"
                    defaultValue={query.max ?? ""}
                  />
                </div>
                <button type="submit" className="price-apply t-mono-xs">Apply</button>
              </Form>
            </div>
            {filterCount > 0 && (
              <Link
                className="clear-link"
                href={href({ selected: {}, min: null, max: null })}
                scroll={false}
                prefetch={false}
              >
                Clear all filters
              </Link>
            )}
          </aside>
        )}

        <div className="grid" data-pending={sortPending || undefined} aria-busy={sortPending || undefined}>
          {total === 0 ? (
            <div className="empty">
              <div className="t-mono-xs" style={{ color: "var(--ink-3)", marginBottom: "var(--s-4)" }}>Arriving Spring/Summer 2026</div>
              <h3>This collection is being shot.</h3>
              <p>We&apos;re photographing the new season at our atelier this week. Message us on WhatsApp and we&apos;ll write to you the morning it goes live.</p>
              <a className="btn btn-primary" href={`${WHATSAPP_LINK}?text=${encodeURIComponent("Hi Elite Zone J — please notify me when the new collection goes live.")}`} target="_blank" rel="noopener noreferrer">
                Notify me on WhatsApp
              </a>
              <div style={{ marginTop: "var(--s-5)" }}>
                <Link href={`/collection?c=${cat}`} className="t-mono-xs" style={{ color: "var(--ink-2)", textDecoration: "underline", textUnderlineOffset: "3px" }}>
                  View all {(parentTitle || "pieces").toLowerCase()} →
                </Link>
              </div>
            </div>
          ) : (
            <CollectionCards items={items} isFabricMode={isFabricMode} />
          )}
        </div>
        {total > pageSize && (
          <>
            <p className="pg-info">{`Showing ${pageStart + 1}–${Math.min(pageStart + items.length, total)} of ${total}`}</p>
            <Pagination
              current={page}
              total={totalPages}
              hrefFor={(n) => href({ page: n }, RESULTS_ID)}
              label="Collection pages"
            />
          </>
        )}
      </section>
    </>
  );
}

// Filter options are links (toggle = navigate to the URL with that value
// added/removed). They work without JS; prefetch is off because a sidebar can
// hold dozens of them, and rel=nofollow keeps crawlers off facet combinations.
type FilterOpt = { value: string; label: string | null; color_hex: string | null };

function FilterGroup({ name, values, active, hrefFor }: { name: string; values: string[]; active: Set<string>; hrefFor: (v: string) => string }) {
  return (
    <div className="filter-group" role="group" aria-label={name}>
      <h4>{name}</h4>
      <div className="filter-chips">
        {values.map(v => (
          <Link key={v} href={hrefFor(v)} scroll={false} prefetch={false} rel="nofollow" className={active.has(v) ? "on" : ""} aria-current={active.has(v) ? "true" : undefined}>{v}</Link>
        ))}
      </div>
    </div>
  );
}

function ColorFilterGroup({ name, options, active, hrefFor }: { name: string; options: FilterOpt[]; active: Set<string>; hrefFor: (v: string) => string }) {
  return (
    <div className="filter-group" role="group" aria-label={name}>
      <h4>{name}</h4>
      <div className="filter-colors">
        {options.map(o => (
          <Link key={o.value} href={hrefFor(o.value)} scroll={false} prefetch={false} rel="nofollow" className={`color-swatch${active.has(o.value) ? " on" : ""}`} aria-current={active.has(o.value) ? "true" : undefined} title={o.label || o.value}>
            <span className="color-swatch__circle" style={{ background: o.color_hex || "#ccc" }} />
            <span className="color-swatch__label">{o.label || o.value}</span>
          </Link>
        ))}
      </div>
    </div>
  );
}

function SizeFilterGroup({ name, options, active, hrefFor }: { name: string; options: FilterOpt[]; active: Set<string>; hrefFor: (v: string) => string }) {
  return (
    <div className="filter-group" role="group" aria-label={name}>
      <h4>{name}</h4>
      <div className="filter-sizes">
        {options.map(o => (
          <Link key={o.value} href={hrefFor(o.value)} scroll={false} prefetch={false} rel="nofollow" className={`size-pill${active.has(o.value) ? " on" : ""}`} aria-current={active.has(o.value) ? "true" : undefined}>
            {o.label || o.value}
          </Link>
        ))}
      </div>
    </div>
  );
}

// Hidden inputs that carry the current listing state through a GET form, so
// submitting the sort/price form keeps everything else. Page is never carried:
// a form submit is a refinement and must restart at page 1.
function HiddenQueryInputs({ query, omit }: { query: CollectionQuery; omit: "sort" | "price" }) {
  return (
    <>
      <input type="hidden" name="c" value={query.cat} />
      {query.sub && <input type="hidden" name="sub" value={query.sub} />}
      {Object.entries(query.selected).flatMap(([k, vals]) =>
        vals.map(v => <input key={`${k}=${v}`} type="hidden" name={filterParamName(k)} value={v} />),
      )}
      {omit !== "price" && query.min !== null && <input type="hidden" name="min" value={query.min} />}
      {omit !== "price" && query.max !== null && <input type="hidden" name="max" value={query.max} />}
      {omit !== "sort" && query.sort !== "newest" && <input type="hidden" name="sort" value={query.sort} />}
    </>
  );
}
