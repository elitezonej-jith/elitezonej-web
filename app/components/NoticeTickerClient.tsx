"use client";
import { usePathname } from "next/navigation";

export type TickerItem = {
  body: string;
  link_href: string | null;
  link_text: string;
  bg: string;
  fg: string;
  target_paths: string;
};

function targetMatches(raw: string, pathname: string): boolean {
  if (raw === "*") return true;
  const list = raw.split(",").map((s) => s.trim()).filter(Boolean);
  return list.some((prefix) => pathname === prefix || pathname.startsWith(prefix.replace(/\/$/, "") + "/"));
}

export default function NoticeTickerClient({ items: all }: { items: TickerItem[] }) {
  const pathname = usePathname() || "/";
  const items = all.filter((n) => targetMatches(n.target_paths, pathname));
  if (items.length === 0) return null;
  const first = items[0];
  return (
    <div className="announce-bar" role="region" aria-label="Site announcements"
         data-testid="notice-ticker"
         style={first.bg || first.fg ? { background: first.bg || undefined, color: first.fg || undefined } : undefined}>
      <div style={{ position: "absolute", width: 1, height: 1, overflow: "hidden", clip: "rect(0 0 0 0)", whiteSpace: "nowrap" }}>
        {items.map((it, i) => (
          <span key={`sr-${i}`}>
            {it.body}{" "}
            {it.link_href && it.link_text && <a href={it.link_href} rel="noopener noreferrer">{it.link_text}</a>}{" "}
          </span>
        ))}
      </div>
      <div className="announce-ticker" aria-hidden="true" inert>
        {[0, 1].map((rep) => (
          <span key={rep} className="announce-ticker__track">
            {items.map((it, i) => (
              <span key={`${rep}-${i}`} style={{ display: "inline-flex", alignItems: "center", gap: 12 }}>
                <span className="announce-item">{it.body}</span>
                {it.link_href && it.link_text && (
                  <a className="announce-item" href={it.link_href} rel="noopener noreferrer" style={{ textDecoration: "underline", marginLeft: 4 }}>
                    {it.link_text}
                  </a>
                )}
                <span className="announce-sep" />
              </span>
            ))}
          </span>
        ))}
      </div>
    </div>
  );
}
