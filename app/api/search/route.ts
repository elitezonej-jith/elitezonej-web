import { NextResponse, type NextRequest } from "next/server";
import { searchProducts, SEARCH_MAX_QUERY_LENGTH } from "@/lib/storefront/search-db";
import imageLoader from "@/lib/image-loader";

// Search-as-you-type suggestions for the header search overlay.
//   GET /api/search?q=sherw&limit=6
//   → { q, total, items: [{ slug, name, price, salePrice, category, thumbnail }] }
// Ranking happens in Postgres (lib/storefront/search-db.ts). Responses are
// public and identical for every visitor, so the CDN caches each query for a
// minute and serves it stale for five more while revalidating.
// Reading request.nextUrl makes this handler request-time (no prerender).

const SEARCH_SUGGEST_MAX = 10;
const DEFAULT_LIMIT = 6;
const MIN_QUERY_LENGTH = 2;

const CACHE_OK = "public, s-maxage=60, stale-while-revalidate=300";

export type SearchSuggestion = {
  slug: string;
  name: string;
  price: number;
  salePrice: number | null;
  /** Category label, e.g. "Suits · Three-Piece". */
  category: string;
  /** Resized (256 px) thumbnail URL, or null. */
  thumbnail: string | null;
};

export type SearchSuggestResponse = { q: string; total: number; items: SearchSuggestion[] };

function parseLimit(raw: string | null): number | null {
  if (raw === null || raw === "") return DEFAULT_LIMIT;
  if (!/^\d{1,3}$/.test(raw)) return null;
  return Math.min(Math.max(Number(raw), 1), SEARCH_SUGGEST_MAX);
}

export async function GET(request: NextRequest): Promise<NextResponse> {
  const params = request.nextUrl.searchParams;
  const limit = parseLimit(params.get("limit"));
  if (limit === null) {
    return NextResponse.json({ error: "limit must be an integer" }, { status: 400, headers: { "Cache-Control": "no-store" } });
  }
  // Longer input is truncated (not rejected) — same cap the search page uses.
  const q = (params.get("q") ?? "").replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
  if (q.length < MIN_QUERY_LENGTH) {
    return NextResponse.json({ q, total: 0, items: [] } satisfies SearchSuggestResponse, { headers: { "Cache-Control": CACHE_OK } });
  }

  try {
    const { items, total } = await searchProducts(q, { limit });
    const body: SearchSuggestResponse = {
      q,
      total,
      items: items.map((i) => ({
        slug: i.slug,
        name: i.name,
        price: i.price,
        salePrice: i.salePrice,
        category: i.category,
        thumbnail: i.thumbnail ? imageLoader({ src: i.thumbnail, width: 256 }) : null,
      })),
    };
    return NextResponse.json(body, { headers: { "Cache-Control": CACHE_OK } });
  } catch (err) {
    console.error("[api/search] query failed:", err);
    return NextResponse.json({ error: "Search is unavailable" }, { status: 500, headers: { "Cache-Control": "no-store" } });
  }
}
