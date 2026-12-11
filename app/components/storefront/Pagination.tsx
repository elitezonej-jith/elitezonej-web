import Link from "next/link";

// Link-based numbered pagination. Every page is a real <a href>, so it works
// without JavaScript and is crawlable; next/link upgrades it to a client-side
// navigation when JS is available. No "use client" — it renders in server or
// client trees alike (the caller supplies `hrefFor`).
type Props = {
  current: number;
  total: number;
  hrefFor: (page: number) => string;
  label?: string;
};

/** 1 … (current-1) current (current+1) … last */
function pageWindow(current: number, total: number): (number | "gap")[] {
  const out: (number | "gap")[] = [];
  for (let i = 1; i <= total; i++) {
    if (i === 1 || i === total || (i >= current - 1 && i <= current + 1)) out.push(i);
    else if (out[out.length - 1] !== "gap") out.push("gap");
  }
  return out;
}

export default function Pagination({ current, total, hrefFor, label = "Pagination" }: Props) {
  if (total <= 1) return null;
  const hasPrev = current > 1;
  const hasNext = current < total;

  return (
    <nav className="pagination" aria-label={label}>
      <ul className="pg-list">
        <li>
          {hasPrev ? (
            <Link className="pg-btn pg-prev" href={hrefFor(current - 1)} rel="prev" aria-label={`Previous page, page ${current - 1}`}>
              <span aria-hidden="true">←</span>
            </Link>
          ) : (
            <span className="pg-btn pg-prev pg-disabled" aria-disabled="true" aria-label="Previous page">
              <span aria-hidden="true">←</span>
            </span>
          )}
        </li>
        {pageWindow(current, total).map((p, i) =>
          p === "gap" ? (
            <li key={`gap-${i}`} className="pg-ellipsis" aria-hidden="true">…</li>
          ) : (
            <li key={p}>
              <Link
                className={`pg-btn pg-num${p === current ? " pg-active" : ""}`}
                href={hrefFor(p)}
                aria-current={p === current ? "page" : undefined}
                aria-label={p === current ? `Page ${p}, current page` : `Page ${p}`}
              >
                {p}
              </Link>
            </li>
          ),
        )}
        <li>
          {hasNext ? (
            <Link className="pg-btn pg-next" href={hrefFor(current + 1)} rel="next" aria-label={`Next page, page ${current + 1}`}>
              <span aria-hidden="true">→</span>
            </Link>
          ) : (
            <span className="pg-btn pg-next pg-disabled" aria-disabled="true" aria-label="Next page">
              <span aria-hidden="true">→</span>
            </span>
          )}
        </li>
      </ul>
    </nav>
  );
}
