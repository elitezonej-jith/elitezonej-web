import type { Metadata } from "next";
import Link from "next/link";
import Header from "../components/Header";
import Footer from "../components/Footer";
import TrustStrip from "../components/TrustStrip";
import CollectionCards from "../collection/CollectionCards";
import Pagination from "../components/storefront/Pagination";
import { searchProductPage, prepareSearchQuery, SEARCH_MAX_QUERY_LENGTH } from "@/lib/storefront/search-db";
import "../styles/collection.css";
import "./search.css";

// Results are ranked and paginated in Postgres (lib/storefront/search-db.ts):
// only the requested page (24 cards, same as /collection) reaches the browser.
// Everything is a plain GET URL (?q=&page=), so it works without JavaScript.
export const dynamic = "force-dynamic";

type RawParams = Record<string, string | string[] | undefined>;
type PageProps = { searchParams: Promise<RawParams> };

const RESULTS_ID = "search-results";

function first(v: string | string[] | undefined): string {
  return (Array.isArray(v) ? v[0] : v) ?? "";
}

function parse(raw: RawParams): { q: string; page: number } {
  const q = first(raw.q).replace(/\s+/g, " ").trim().slice(0, SEARCH_MAX_QUERY_LENGTH);
  const p = first(raw.page).trim();
  const page = /^\d{1,6}$/.test(p) ? Math.max(1, Number(p)) : 1;
  return { q, page };
}

function searchHref(q: string, page: number, hash?: string): string {
  const sp = new URLSearchParams({ q });
  if (page > 1) sp.set("page", String(page));
  return `/search?${sp.toString()}${hash ? `#${hash}` : ""}`;
}

export async function generateMetadata({ searchParams }: PageProps): Promise<Metadata> {
  const { q } = parse(await searchParams);
  return {
    title: q ? `Search: ${q}` : "Search",
    // Internal search results are thin/duplicate content for Google.
    robots: { index: false, follow: true },
  };
}

function SearchForm({ q }: { q: string }) {
  return (
    <form className="search-page-form" action="/search" method="get" role="search">
      <label htmlFor="search-page-q" className="search-page-label t-mono-xs">Search the collection</label>
      <div className="search-page-row">
        <input
          id="search-page-q"
          type="search"
          name="q"
          defaultValue={q}
          placeholder="Search products…"
          maxLength={SEARCH_MAX_QUERY_LENGTH}
          autoComplete="off"
        />
        <button type="submit" className="btn btn-primary">Search</button>
      </div>
    </form>
  );
}

function CategoryLinks() {
  return (
    <nav className="search-page-cats" aria-label="Browse categories">
      <Link href="/collection?c=men" className="btn btn-secondary">Men</Link>
      <Link href="/collection?c=women" className="btn btn-secondary">Women</Link>
      <Link href="/collection?c=accessories" className="btn btn-secondary">Accessories</Link>
      <Link href="/collection?c=fabrics" className="btn btn-secondary">Fabrics</Link>
      <Link href="/collection?c=all" className="btn btn-secondary">View All</Link>
    </nav>
  );
}

export default async function SearchPage({ searchParams }: PageProps) {
  const { q, page: requestedPage } = parse(await searchParams);
  const searchable = prepareSearchQuery(q) !== null;

  if (!searchable) {
    return (
      <>
        <Header />
        <main>
          <section className="search-page-empty">
            <h1>Search</h1>
            <SearchForm q={q} />
            <CategoryLinks />
          </section>
        </main>
        <TrustStrip />
        <Footer />
      </>
    );
  }

  const result = await searchProductPage(q, requestedPage);

  if (result.total === 0) {
    return (
      <>
        <Header />
        <main>
          <section className="search-page-empty">
            <h1>No results for &ldquo;{q}&rdquo;</h1>
            <p>Check the spelling or try a broader term.</p>
            <SearchForm q={q} />
            <CategoryLinks />
          </section>
        </main>
        <TrustStrip />
        <Footer />
      </>
    );
  }

  const { items, total, page, pageSize, totalPages } = result;
  const pageStart = (page - 1) * pageSize;

  return (
    <>
      <Header />
      <main>
        <section className="cat-header">
          <div className="crumb t-mono-xs">
            <Link href="/">Home</Link>
            <span className="sep">/</span>
            <span>Search</span>
          </div>
          <h1>Results for &ldquo;{q}&rdquo;</h1>
          <p className="standfirst">{`${total} product${total !== 1 ? "s" : ""} found`}</p>
          <SearchForm q={q} />
        </section>

        <div className="toolbar" id={RESULTS_ID}>
          <span className="count t-mono-xs" aria-live="polite">{total} piece{total === 1 ? "" : "s"}</span>
        </div>

        <section className="plp plp-no-filters">
          <div className="grid">
            <CollectionCards items={items} isFabricMode={false} />
          </div>
          {total > pageSize && (
            <>
              <p className="pg-info">{`Showing ${pageStart + 1}–${Math.min(pageStart + items.length, total)} of ${total}`}</p>
              <Pagination
                current={page}
                total={totalPages}
                hrefFor={(n) => searchHref(q, n, RESULTS_ID)}
                label="Search result pages"
              />
            </>
          )}
        </section>
      </main>
      <TrustStrip />
      <Footer />
    </>
  );
}
