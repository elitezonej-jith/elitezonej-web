import "server-only";
import { sql } from "../db";
import { istDaysAgo } from "../../time";

// Owner-only financial read model. Read-only: nothing here writes, and it does
// not touch the ring-fenced order/payment repos — it just queries their tables.
// Money is whole rupees (INTEGER) throughout the schema.

export type FinanceSummary = {
  days: number;
  gross: number;          // value of all non-cancelled orders in the window
  grossPrior: number;     // same, previous window of equal length
  collected: number;      // money held: payment_status = 'paid' (any order status)
  pending: number;        // not cancelled, payment_status = 'pending'
  refunded: number;       // money given back (sum of recorded refunds)
  cancelled: number;      // value of cancelled orders (lost revenue)
  discounts: number;      // promo/flash discounts given on non-cancelled orders
  shipping: number;       // shipping charged on non-cancelled orders
  gst: number;            // GST embedded in non-cancelled order items
  orders: number;
  paidOrders: number;
  aov: number;
  stockValue: number;     // retail value of units currently in stock
  stockUnits: number;
};

export type DailyRow = { day: string; gross: number; collected: number };
export type StatusRow = { status: string; orders: number; value: number };
export type TopRow = { slug: string; name: string; units: number; revenue: number };
export type PromoRow = { code: string; orders: number; discount: number };

const iso = (daysAgo: number) => new Date(Date.now() - daysAgo * 86400000).toISOString();
const n = (v: unknown) => Number(v ?? 0);

export async function getFinanceSummary(days: number): Promise<FinanceSummary> {
  const from = iso(days);
  const prior = iso(days * 2);
  const [cur, prev, cancelled, gst, stock, money] = await Promise.all([
    sql.get<Record<string, number | string>>(
      `SELECT COALESCE(SUM(total),0) AS gross,
              COALESCE(SUM(CASE WHEN payment_status = 'pending' THEN total ELSE 0 END),0) AS pending,
              COALESCE(SUM(discount),0) AS discounts,
              COALESCE(SUM(shipping),0) AS shipping,
              COUNT(*) AS orders
         FROM orders WHERE status <> 'cancelled' AND created_at >= ?`,
      [from],
    ),
    sql.get<{ gross: number | string }>(
      `SELECT COALESCE(SUM(total),0) AS gross FROM orders
        WHERE status <> 'cancelled' AND created_at >= ? AND created_at < ?`,
      [prior, from],
    ),
    sql.get<{ v: number | string }>(
      `SELECT COALESCE(SUM(total),0) AS v FROM orders WHERE status = 'cancelled' AND created_at >= ?`,
      [from],
    ),
    sql.get<{ v: number | string }>(
      `SELECT COALESCE(SUM(oi.gst_amount),0) AS v FROM order_items oi
         JOIN orders o ON o.id = oi.order_id
        WHERE o.status <> 'cancelled' AND o.created_at >= ?`,
      [from],
    ),
    sql.get<{ value: number | string; units: number | string }>(
      `SELECT COALESCE(SUM(i.stock * COALESCE(p.sale_price, p.price)),0) AS value,
              COALESCE(SUM(i.stock),0) AS units
         FROM inventory i JOIN products p ON p.slug = i.product_slug
        WHERE p.status = 'active'`,
    ),
    // Money actually held / given back — counted on every order, cancelled
    // ones included (a cancelled order can still hold money until refunded).
    sql.get<Record<string, number | string>>(
      `SELECT COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN o.total ELSE 0 END),0) AS collected,
              COALESCE(SUM(CASE WHEN o.payment_status = 'paid' THEN 1 ELSE 0 END),0) AS paid_orders,
              COALESCE((SELECT SUM(p.refunded_paise) FROM payments p JOIN orders o2 ON o2.id = p.order_id
                         WHERE o2.created_at >= ?),0) / 100 AS refunded
         FROM orders o WHERE o.created_at >= ?`,
      [from, from],
    ),
  ]);
  const orders = n(cur?.orders);
  const gross = n(cur?.gross);
  return {
    days,
    gross,
    grossPrior: n(prev?.gross),
    collected: n(money?.collected),
    pending: n(cur?.pending),
    refunded: Math.round(n(money?.refunded)),
    cancelled: n(cancelled?.v),
    discounts: n(cur?.discounts),
    shipping: n(cur?.shipping),
    gst: n(gst?.v),
    orders,
    paidOrders: n(money?.paid_orders),
    aov: orders ? Math.round(gross / orders) : 0,
    stockValue: n(stock?.value),
    stockUnits: n(stock?.units),
  };
}

export async function getDailyFinance(days: number): Promise<DailyRow[]> {
  const rows = await sql.all<{ day: string; gross: number | string; collected: number | string }>(
    `SELECT substr(CAST(created_at AS TEXT),1,10) AS day,
            COALESCE(SUM(total),0) AS gross,
            COALESCE(SUM(CASE WHEN payment_status = 'paid' THEN total ELSE 0 END),0) AS collected
       FROM orders WHERE status <> 'cancelled' AND created_at >= ?
      GROUP BY substr(CAST(created_at AS TEXT),1,10) ORDER BY day ASC`,
    [iso(days)],
  );
  const map = new Map(rows.map((r) => [r.day, r] as const));
  const out: DailyRow[] = [];
  for (let i = days - 1; i >= 0; i--) {
    const key = istDaysAgo(i); // SQL buckets by IST day (session time zone)
    const r = map.get(key);
    out.push({ day: key, gross: n(r?.gross), collected: n(r?.collected) });
  }
  return out;
}

export async function getOrdersByStatus(days: number): Promise<StatusRow[]> {
  const rows = await sql.all<{ status: string; orders: number | string; value: number | string }>(
    `SELECT status, COUNT(*) AS orders, COALESCE(SUM(total),0) AS value
       FROM orders WHERE created_at >= ? GROUP BY status ORDER BY orders DESC`,
    [iso(days)],
  );
  return rows.map((r) => ({ status: r.status, orders: n(r.orders), value: n(r.value) }));
}

export async function getTopProducts(days: number, limit = 8): Promise<TopRow[]> {
  const rows = await sql.all<{ slug: string; name: string; units: number | string; revenue: number | string }>(
    `SELECT oi.product_slug AS slug, p.name AS name, SUM(oi.qty) AS units,
            SUM(oi.qty * oi.unit_price) AS revenue
       FROM order_items oi
       JOIN orders o ON o.id = oi.order_id
       JOIN products p ON p.slug = oi.product_slug
      WHERE o.status <> 'cancelled' AND o.created_at >= ?
      GROUP BY oi.product_slug, p.name ORDER BY revenue DESC LIMIT ?`,
    [iso(days), limit],
  );
  return rows.map((r) => ({ slug: r.slug, name: r.name, units: n(r.units), revenue: n(r.revenue) }));
}

export async function getPromoUsage(days: number): Promise<PromoRow[]> {
  const rows = await sql.all<{ code: string; orders: number | string; discount: number | string }>(
    `SELECT promo_code AS code, COUNT(*) AS orders, COALESCE(SUM(discount),0) AS discount
       FROM orders WHERE promo_code IS NOT NULL AND promo_code <> ''
        AND status <> 'cancelled' AND created_at >= ?
      GROUP BY promo_code ORDER BY discount DESC LIMIT 8`,
    [iso(days)],
  );
  return rows.map((r) => ({ code: r.code, orders: n(r.orders), discount: n(r.discount) }));
}
