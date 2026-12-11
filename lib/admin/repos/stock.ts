import "server-only";
import type { SqlClient } from "../db";

/** A line that moves stock: ready-made items by size, fabric by colour (metres). */
export type StockLine = {
  product_slug: string;
  size: string | null;
  colour: string | null;
  qty: number;
  is_fabric: boolean | number;
};

/** Bespoke/custom service lines have no inventory. */
function untracked(slug: string): boolean {
  return slug === "custom" || slug.startsWith("custom:");
}

/**
 * Lenient stock movement inside the caller's transaction, for counter sales
 * (walk-in) where the sale has already happened and must not be blocked:
 * `direction -1` takes stock (never below zero), `+1` puts it back.
 * Postgres has no scalar MAX(a, b) — GREATEST is the portable clamp.
 */
export async function moveStock(t: SqlClient, lines: StockLine[], direction: -1 | 1): Promise<void> {
  for (const it of lines) {
    if (untracked(it.product_slug) || !(it.qty > 0)) continue;
    const delta = direction * it.qty;
    if (it.is_fabric) {
      if (!it.colour) continue;
      await t.run(
        "UPDATE fabric_colours SET stock_meters = GREATEST(0, stock_meters + ?) WHERE product_slug = ? AND name = ?",
        [delta, it.product_slug, it.colour],
      );
      await t.run(
        "UPDATE fabric_meta SET stock_meters_total = GREATEST(0, stock_meters_total + ?) WHERE product_slug = ?",
        [delta, it.product_slug],
      );
    } else if (it.size) {
      await t.run(
        `UPDATE inventory
            SET stock = GREATEST(0, stock + ?),
                oos_flag = CASE WHEN GREATEST(0, stock + ?) <= 0 THEN 1 ELSE 0 END
          WHERE product_slug = ? AND size = ?`,
        [delta, delta, it.product_slug, it.size],
      );
    }
  }
}
