import type { Metadata } from "next";
import { cache } from "react";
import Header from "../components/Header";
import Footer from "../components/Footer";
import TrustStrip from "../components/TrustStrip";
import CollectionView from "./CollectionView";
import { listCollectionPage } from "../../lib/storefront/catalogue";
import {
  collectionHref,
  isRefined,
  parseCollectionQuery,
  type CollectionFilterDef,
  type CollectionQuery,
  type RawSearchParams,
} from "../../lib/storefront/catalogue-query";
import { getCategoryMeta } from "../../lib/storefront/nav";
import { CAT_DATA, SUBCATS } from "@/lib/subcats";
import { sql } from "@/lib/admin/db";
import { getAggregatedFilters } from "@/lib/admin/repos/category-filters";

// Temporarily force-dynamic: Vercel build can't reach Neon to prerender ISR.
// (It also reads searchParams, so it is request-time either way.)
export const dynamic = "force-dynamic";

type PageProps = { searchParams: Promise<RawSearchParams> };

// Category-aware filters from the DB (bubble-down: self + descendants).
// React `cache` dedupes the work between generateMetadata and the page.
const loadFilters = cache(async (slug: string): Promise<CollectionFilterDef[]> => {
  const catRow = await sql.get<{ id: number }>("SELECT id FROM categories WHERE slug = ?", [slug]);
  if (!catRow) return [];
  const aggregated = await getAggregatedFilters(catRow.id);
  return aggregated.map((f) => ({
    name: f.name,
    field_key: f.field_key,
    filter_type: f.filter_type,
    options: f.options.map((o) => ({ value: o.value, label: o.label, color_hex: o.color_hex })),
  }));
});

// One server-side page of results. Keyed by the normalised query string so
// generateMetadata (canonical needs the clamped page) and the page share it.
const loadListing = cache(async (queryKey: string, filtersKey: string) => {
  const q = JSON.parse(queryKey) as CollectionQuery;
  const filters = JSON.parse(filtersKey) as CollectionFilterDef[];
  return listCollectionPage(q, filters);
});

async function resolve(searchParams: Promise<RawSearchParams>) {
  const raw = await searchParams;
  const { cat, sub } = parseCollectionQuery(raw, []);
  // DB filters never apply to the fabrics view (matches the old client).
  const filters = cat === "fabrics" ? [] : await loadFilters(sub || cat);
  const query = parseCollectionQuery(raw, filters);
  const listing = await loadListing(JSON.stringify(query), JSON.stringify(filters));
  return { query, filters, listing };
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { query, listing } = await resolve(searchParams);
  const { cat, sub } = query;
  const meta = await getCategoryMeta(cat, sub);
  const refined = isRefined(query);
  // Canonical: the unfiltered listing. Page 1 has no `page` param; deeper
  // pages of the plain listing are self-canonical. Filtered / re-sorted /
  // price-bounded views point at the base listing and are kept out of the
  // index (links still followed) so facet combinations don't flood search.
  const canonical = collectionHref({
    cat, sub, sort: "newest", page: refined ? 1 : listing.page, min: null, max: null, selected: {},
  });
  const title = seoTitle(cat, sub, meta.title);
  return {
    title: !refined && listing.page > 1 ? `${title} — Page ${listing.page}` : title,
    description: meta.stand,
    alternates: { canonical },
    ...(refined ? { robots: { index: false, follow: true } } : {}),
  };
}

// Search-friendly titles. The on-page heading stays short ("Men"); the
// <title> says what people actually search for ("men's tailored suits").
const CATEGORY_TITLES: Record<string, string> = {
  men: "Men's Tailored Suits, Shirts & Sherwanis",
  women: "Women's Designer Wear, Blazers & Lehengas",
  fabrics: "Premium Suiting & Shirting Fabrics by the Metre",
  accessories: "Brooches, Lapel Pins, Buttons & Men's Accessories",
  new: "New Arrivals: Tailoring & Designer Wear",
  sale: "Sale on Tailored Suits & Designer Wear",
  all: "All Tailoring, Designer Wear & Accessories",
  festive: "Festive Wear: Sherwanis, Lehengas & Bandhgalas",
};

function seoTitle(cat: string, sub: string, label: string): string {
  if (!sub) return CATEGORY_TITLES[cat] ?? label;
  // Subcategory: "Business Suits for Men", "Blazers for Women".
  if (cat === "men") return `${label} for Men`;
  if (cat === "women") return `${label} for Women`;
  return label;
}

export default async function CollectionPage({ searchParams }: PageProps) {
  const { query, filters, listing } = await resolve(searchParams);
  const { cat, sub } = query;

  const [meta, parentTitle] = await Promise.all([
    getCategoryMeta(cat, sub),
    CAT_DATA[cat] ? getCategoryMeta(cat, "").then((m) => m.title) : Promise.resolve(""),
  ]);
  const hasSub = !!(sub && SUBCATS[cat]?.[sub]);

  return (
    <>
      <Header />
      <main>
        <CollectionView
          query={query}
          items={listing.items}
          total={listing.total}
          page={listing.page}
          totalPages={listing.totalPages}
          pageSize={listing.pageSize}
          headTitle={meta.title}
          headStand={meta.stand}
          parentTitle={parentTitle}
          hasSub={hasSub}
          filters={filters}
        />
      </main>
      <TrustStrip />
      <Footer />
    </>
  );
}
