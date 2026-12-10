// Server component — reads live "scroll" notices from the admin database and
// hands them to a tiny client filter (per-page targeting needs usePathname).
// Rendered by <Header/>, so every storefront page shows what the console
// publishes. Console writes call revalidatePath("/", "layout") so ISR pages
// pick changes up immediately.

import { listNotices } from "../../lib/admin/repos/notices";
import { safeHref } from "../../lib/sanitize";
import NoticeTickerClient from "./NoticeTickerClient";

export default async function NoticeTicker() {
  const notices = await listNotices({ onlyLive: true, type: "scroll" });
  if (notices.length === 0) return null;
  const items = notices.map((n) => ({
    body: n.body,
    link_href: safeHref(n.link_href),
    link_text: n.link_text,
    bg: n.color_bg,
    fg: n.color_fg,
    target_paths: n.target_paths || "*",
  }));
  return <NoticeTickerClient items={items} />;
}
