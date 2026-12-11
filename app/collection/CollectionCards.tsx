"use client";
import { useState } from "react";
import Link from "next/link";
import Image from "next/image";
import type { Product } from "@/lib/products";
import { fmtINR } from "@/lib/format";
import { imgFabric } from "@/lib/images";
import WishlistButton from "../components/WishlistButton";
import QuickAddButton from "../components/QuickAddButton";
import Reveal from "../components/Reveal";

// The collection product cards, shared by the server-paginated /collection
// view (CollectionView) and the client-side list used by /search and /premium
// (CollectionClient). Markup moved verbatim — one place to change a card.
// Only the first card of the rendered page gets `priority` (the LCP image).
export default function CollectionCards({ items, isFabricMode }: { items: Product[]; isFabricMode: boolean }) {
  if (isFabricMode) {
    return (
      <>
        {items.map((p, i) => (
          <Reveal as="div" key={p.slug} className="fabric-card qa-host" delay={(i % 4) as 0 | 1 | 2 | 3} aria-label={`${p.name} — ${p.colour}`}>
            <Link href={`/products/${p.slug}`} aria-label={p.name}>
              <div className="swatch" style={{ backgroundColor: p.colourHex || "var(--paper-2)" }}>
                {(() => {
                  const uploaded = p.thumbnail || p.images?.[0];
                  const src = uploaded || (p.colour ? imgFabric(p.slug, p.colour, "front") : null);
                  return src ? (
                    <Image
                      src={src}
                      alt={`${p.name}${p.colour ? ` — ${p.colour} texture` : " texture"}`}
                      fill
                      sizes="(max-width: 720px) 100vw, (max-width: 1024px) 50vw, 33vw"
                      loading="lazy"
                    />
                  ) : null;
                })()}
                <WishlistButton slug={p.slug} name={p.name} />
                <QuickAddButton product={p} />
              </div>
            </Link>
            <Link href={`/products/${p.slug}`}>
              <h3>{p.name}</h3>
            </Link>
          </Reveal>
        ))}
      </>
    );
  }
  return (
    <>
      {items.map((p, i) => (
        <Reveal as="div" key={p.slug} className="pcard qa-host" delay={(i % 4) as 0 | 1 | 2 | 3}>
          <PlateWithLoad slug={p.slug} name={p.name} thumbnail={p.thumbnail} images={p.images} priority={i === 0} product={p} />
          <Link href={`/products/${p.slug}`} className="meta-link">
            <div className="meta">
              <h3 className="name">{p.name}</h3>
              <div className="row">
                {p.salePrice ? (
                  <span className="price-group">
                    <span className="price price-sale">{fmtINR(p.salePrice)}</span>
                    <span className="price price-orig">{fmtINR(p.price)}</span>
                  </span>
                ) : (
                  <span className="price">{fmtINR(p.price)}</span>
                )}
                <span className="tag">{p.fabric} · {p.fit}</span>
              </div>
            </div>
          </Link>
        </Reveal>
      ))}
    </>
  );
}

function PlateWithLoad({ slug, name, thumbnail, images, priority, product }: { slug: string; name: string; thumbnail?: string | null; images?: string[]; priority: boolean; product: Product }) {
  const [loaded, setLoaded] = useState(false);
  const primary = thumbnail || images?.[0] || `/generated/${slug}/01-front.webp`;
  const alt = images?.[1] || `/generated/${slug}/02-overview.webp`;
  const p = product;
  return (
    <div className="plate" data-loaded={loaded || undefined}>
      <Link href={`/products/${slug}`} aria-label={name}>
        <Image className="primary" src={primary} alt={`${name} front`} fill sizes="(max-width: 720px) 50vw, 33vw" priority={priority} loading={priority ? "eager" : "lazy"} onLoad={() => setLoaded(true)} />
        <Image className="alt" src={alt} alt={`${name} overview`} fill sizes="(max-width: 720px) 50vw, 33vw" loading="lazy" />
      </Link>
      {(p.badge || p.salePrice || p.isNewArrival || p.isFeatured || p.isTrending) && (
        <div className="badge-stack">
          {p.salePrice && <span className="badge badge-sale t-mono-xs">Sale</span>}
          {p.badge && p.badge !== "Sale" && <span className="badge badge-new t-mono-xs">{p.badge}</span>}
          {!p.badge && p.isNewArrival && <span className="badge badge-new t-mono-xs">New</span>}
          {!p.badge && !p.isNewArrival && p.isFeatured && <span className="badge badge-new t-mono-xs">Featured</span>}
          {!p.badge && !p.isNewArrival && !p.isFeatured && p.isTrending && <span className="badge badge-new t-mono-xs">Trending</span>}
        </div>
      )}
      <WishlistButton slug={slug} name={name} />
      <QuickAddButton product={p} />
    </div>
  );
}
