import "server-only";
import { randomUUID } from "node:crypto";
import { sql } from "../db";
import { upsertCustomer } from "./customers";
import { moveStock } from "./stock";
import type { Order, OrderItem, OrderStatus, Courier } from "../types";
import type { PricedLine, Pricing } from "../../storefront/checkout";

export type OrderListRow = Order & { customer: string; email: string };

export async function listOrders(filter?: {
  status?: OrderStatus;
  q?: string;
  limit?: number;
  offset?: number;
}): Promise<OrderListRow[]> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter?.status) { where.push("o.status = ?"); params.push(filter.status); }
  if (filter?.q) {
    where.push("(o.id LIKE ? OR c.email LIKE ? OR c.first_name LIKE ? OR c.last_name LIKE ?)");
    const q = `%${filter.q}%`;
    params.push(q, q, q, q);
  }
  // created_at is timestamptz (PG) / ISO TEXT (SQLite) — both sort correctly
  // without the SQLite-only datetime() wrapper.
  const query = `SELECT o.*, c.first_name || ' ' || c.last_name as customer, c.email
               FROM orders o JOIN customers c ON c.id = o.customer_id
               ${where.length ? "WHERE " + where.join(" AND ") : ""}
               ORDER BY o.created_at DESC
               LIMIT ? OFFSET ?`;
  params.push(filter?.limit ?? 50, filter?.offset ?? 0);
  return sql.all<OrderListRow>(query, params);
}

export async function countOrders(filter?: { status?: OrderStatus; q?: string }): Promise<number> {
  const where: string[] = [];
  const params: unknown[] = [];
  if (filter?.status) { where.push("o.status = ?"); params.push(filter.status); }
  if (filter?.q) {
    where.push("(o.id LIKE ? OR c.email LIKE ?)");
    const q = `%${filter.q}%`;
    params.push(q, q);
  }
  const query = `SELECT COUNT(*) as n FROM orders o JOIN customers c ON c.id = o.customer_id
               ${where.length ? "WHERE " + where.join(" AND ") : ""}`;
  // Postgres returns COUNT(*) as a bigint string; coerce for both drivers.
  const row = await sql.get<{ n: number | string }>(query, params);
  return Number(row?.n ?? 0);
}

export async function getOrder(
  id: string,
): Promise<(Order & { customer: string; email: string; phone: string | null; city: string | null }) | null> {
  return sql.get<Order & { customer: string; email: string; phone: string | null; city: string | null }>(
    `SELECT o.*, c.first_name || ' ' || c.last_name as customer,
            c.email, c.phone, c.city
     FROM orders o JOIN customers c ON c.id = o.customer_id
     WHERE o.id = ?`,
    [id],
  );
}

export async function getOrderItems(
  id: string,
): Promise<Array<OrderItem & { product_name: string }>> {
  return sql.all<OrderItem & { product_name: string }>(
    `SELECT oi.*, p.name as product_name
     FROM order_items oi LEFT JOIN products p ON p.slug = oi.product_slug
     WHERE oi.order_id = ?`,
    [id],
  );
}

export async function setOrderStatus(id: string, status: OrderStatus): Promise<void> {
  await sql.run(
    "UPDATE orders SET status = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [status, id],
  );
  // Release first-order claim if the order is cancelled
  if (status === "cancelled") {
    await sql.run(
      "DELETE FROM first_order_claims WHERE order_id = ? AND status = 'pending'",
      [id],
    );
  }
}

export async function setOrderNotes(id: string, notes: string): Promise<void> {
  await sql.run(
    "UPDATE orders SET notes = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
    [notes, id],
  );
}

// ── Walk-in order editing ─────────────────────────────────────────────────────

export type UpdateOrderData = {
  customer_name: string;
  customer_phone: string;
  customer_email: string;
  items: Array<{
    product_slug: string;
    product_name: string;
    size: string | null;
    colour: string | null;
    qty: number;
    unit_price: number;
    is_fabric: boolean;
  }>;
  subtotal: number;
  discount: number;
  tax: number;
  total: number;
  payment_status: "pending" | "paid";
  /** cash / upi / card for a paid walk-in; "pending" when not yet paid. */
  payment_method?: string;
  notes: string;
};

export async function updateOrder(id: string, data: UpdateOrderData): Promise<void> {
  const nameParts = data.customer_name.trim().split(/\s+/);
  const firstName = nameParts[0] || "Walk-in";
  const lastName = nameParts.slice(1).join(" ") || "";

  await sql.tx(async (t) => {
    const before = await t.get<{ customer_id: number; total: number; payment_status: string }>(
      "SELECT customer_id, total, payment_status FROM orders WHERE id = ?",
      [id],
    );
    if (!before) throw new Error("Order not found.");
    const oldItems = await t.all<{
      product_slug: string; size: string | null; colour: string | null; qty: number; is_fabric: number;
    }>("SELECT product_slug, size, colour, qty, is_fabric FROM order_items WHERE order_id = ?", [id]);

    // Update order row
    await t.run(
      `UPDATE orders SET
         ship_name = ?, email = ?, phone = ?, subtotal = ?, discount = ?,
         tax = ?, total = ?, payment_status = ?, notes = ?,
         updated_at = CURRENT_TIMESTAMP
       WHERE id = ?`,
      [
        data.customer_name, data.customer_email, data.customer_phone,
        data.subtotal, data.discount, data.tax, data.total,
        data.payment_status, data.notes || null, id,
      ],
    );

    // Update customer record
    await t.run(
      "UPDATE customers SET first_name = ?, last_name = ?, phone = ? WHERE id = ?",
      [firstName, lastName, data.customer_phone, before.customer_id],
    );
    if (data.customer_email && !data.customer_email.includes("@placeholder.local")) {
      await t.run(
        "UPDATE customers SET email = ? WHERE id = ?",
        [data.customer_email, before.customer_id],
      );
    }

    // Lifetime totals count paid orders only: move by the difference.
    const wasPaid = before.payment_status === "paid";
    const nowPaid = data.payment_status === "paid";
    const dOrders = (nowPaid ? 1 : 0) - (wasPaid ? 1 : 0);
    const dSpent = (nowPaid ? data.total : 0) - (wasPaid ? Number(before.total) : 0);
    if (dOrders !== 0 || dSpent !== 0) {
      await t.run(
        `UPDATE customers SET total_orders = GREATEST(0, total_orders + ?),
                              total_spent = GREATEST(0, total_spent + ?) WHERE id = ?`,
        [dOrders, dSpent, before.customer_id],
      );
    }

    // Replace line items, moving stock: the old lines go back on the shelf,
    // the new ones come off it.
    await moveStock(t, oldItems, 1);
    await t.run("DELETE FROM order_items WHERE order_id = ?", [id]);
    for (const item of data.items) {
      await t.run(
        `INSERT INTO order_items (order_id, product_slug, qty, unit_price, size, colour, is_fabric)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, item.product_slug, item.qty, item.unit_price, item.size, item.colour, item.is_fabric ? 1 : 0],
      );
    }
    await moveStock(t, data.items, -1);

    // Keep the offline payment record in step with the order.
    const method = data.payment_method && data.payment_method !== "pending" ? data.payment_method : null;
    const upd = await t.run(
      `UPDATE payments SET amount = ?, status = ?, method = COALESCE(?, method),
              provider_payment_id = CASE WHEN ? THEN COALESCE(provider_payment_id, ?) ELSE NULL END,
              updated_at = CURRENT_TIMESTAMP
        WHERE order_id = ? AND provider = 'offline' AND status IN ('created', 'paid')`,
      [data.total, nowPaid ? "paid" : "created", method, nowPaid, method ? `walkin:${method}` : null, id],
    );
    if (upd.count === 0) {
      const exists = await t.get("SELECT 1 AS x FROM payments WHERE order_id = ?", [id]);
      if (!exists) {
        await t.run(
          `INSERT INTO payments (id, order_id, provider, provider_order_id, provider_payment_id, amount, currency, status, method)
           VALUES (?, ?, 'offline', NULL, ?, ?, 'INR', ?, ?)`,
          [
            `pay_${randomUUID().replace(/-/g, "").slice(0, 20)}`, id,
            nowPaid && method ? `walkin:${method}` : null, data.total, nowPaid ? "paid" : "created", method,
          ],
        );
      }
    }
  });
}

// ── Storefront checkout ──────────────────────────────────────────────────────

export type ContactSnapshot = {
  email: string;
  first_name: string;
  last_name: string;
  phone: string;
  ship_line1: string;
  ship_line2: string;
  ship_city: string;
  ship_state: string;
  ship_pincode: string;
  ship_country: string;
};

function newOrderId(): string {
  return `EZJ-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
}

/**
 * Creates an unpaid order (status `new`, payment_status `pending`) plus its
 * items, upserting the customer. Money values come from the server-side
 * pricing engine — never from the client. Returns the new order id.
 */
export async function createPendingOrder(args: {
  contact: ContactSnapshot;
  lines: PricedLine[];
  pricing: Pricing;
}): Promise<string> {
  const { contact, lines, pricing } = args;
  const customerId = await upsertCustomer({
    email: contact.email,
    first_name: contact.first_name,
    last_name: contact.last_name,
    phone: contact.phone || null,
    city: contact.ship_city || null,
  });
  const id = newOrderId();
  await sql.tx(async (t) => {
    await t.run(
      `INSERT INTO orders (
         id, customer_id, status, payment_status, subtotal, discount, shipping,
         tax, total, currency, promo_code, email, phone, ship_name, ship_line1,
         ship_line2, ship_city, ship_state, ship_pincode, ship_country
       ) VALUES (?, ?, 'new', 'pending', ?, ?, ?, ?, ?, 'INR', ?, ?, ?, ?, ?, ?, ?, ?, ?, ?)`,
      [
        id,
        customerId,
        pricing.subtotal,
        pricing.discount,
        pricing.shipping,
        pricing.tax,
        pricing.total,
        pricing.promo_code,
        contact.email,
        contact.phone,
        `${contact.first_name} ${contact.last_name}`.trim(),
        contact.ship_line1,
        contact.ship_line2,
        contact.ship_city,
        contact.ship_state,
        contact.ship_pincode,
        contact.ship_country,
      ],
    );
    for (const l of lines) {
      await t.run(
        `INSERT INTO order_items (order_id, product_slug, qty, unit_price, size, colour, is_fabric)
         VALUES (?, ?, ?, ?, ?, ?, ?)`,
        [id, l.slug, l.qty, l.unit_price, l.size, l.colour, l.is_fabric ? 1 : 0],
      );
    }

    // Atomic first-order claim: the UNIQUE(customer_id) constraint on
    // first_order_claims guarantees that only ONE pending order per customer
    // can hold the first-order discount. If a concurrent transaction already
    // claimed, this INSERT throws a UNIQUE violation → the transaction rolls
    // back → no order is created → checkout returns an error.
    if (pricing.isFirstOrder && pricing.promo_code) {
      await t.run(
        `INSERT INTO first_order_claims (customer_id, order_id, promo_code, status)
         VALUES (?, ?, ?, 'pending')`,
        [customerId, id, pricing.promo_code],
      );
    }
  });
  return id;
}

/** fulfilOrderPaid: the order was cancelled before the money arrived. */
export const ORDER_CANCELLED_ERROR = "Order cancelled before payment";
/** fulfilOrderPaid: the order is already settled another way (e.g. refunded). */
export const ORDER_CLOSED_ERROR = "Order closed";

export type FulfilResult =
  | { ok: true; alreadyPaid: boolean }
  | { ok: false; error: string };

/**
 * Marks a pending order as paid in a single transaction: re-validates and
 * decrements stock, bumps promo usage and customer lifetime totals, and
 * settles the payment row. Idempotent — a second call (e.g. webhook after the
 * client callback) is a safe no-op (the `payment_status === 'paid'` guard
 * returns early before any stock is touched).
 *
 * NOTE: Postgres-only `SELECT … FOR UPDATE` row-locking is intentionally NOT
 * used here (no SQLite equivalent in the dual-driver contract). Correctness
 * under concurrent client-confirm + webhook is preserved by the idempotent
 * alreadyPaid guard inside the transaction. A driver-gated FOR UPDATE is a
 * tracked optional hardening, not required for correctness.
 */
export async function fulfilOrderPaid(
  orderId: string,
  meta: { providerPaymentId: string | null },
): Promise<FulfilResult> {
  try {
    return await sql.tx(async (t): Promise<FulfilResult> => {
      const order = await t.get<Order & Record<string, unknown>>(
        "SELECT * FROM orders WHERE id = ?",
        [orderId],
      );
      if (!order) return { ok: false, error: "Order not found." };

      // Atomic claim (RF-9): the conditional UPDATE is the first write, so its
      // row lock makes exactly ONE racing transaction (callback, webhook,
      // sweep) flip the order to paid; the losers see count === 0 and change
      // nothing. Only an unpaid (pending/failed), not-cancelled order can
      // become paid — a refunded order must never be revived by a late
      // "captured" event, and a payment for an order cancelled before payment
      // is refunded by the caller instead of silently reviving the order.
      const claim = await t.run(
        `UPDATE orders SET status = 'confirmed', payment_status = 'paid', updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND payment_status IN ('pending', 'failed') AND status <> 'cancelled'`,
        [orderId],
      );
      if (claim.count === 0) {
        const now = await t.get<{ status: string; payment_status: string }>(
          "SELECT status, payment_status FROM orders WHERE id = ?",
          [orderId],
        );
        if (!now || now.payment_status === "paid") return { ok: true, alreadyPaid: true };
        if (now.status === "cancelled" && (now.payment_status === "pending" || now.payment_status === "failed")) {
          return { ok: false, error: ORDER_CANCELLED_ERROR };
        }
        return { ok: false, error: `${ORDER_CLOSED_ERROR} (${now.payment_status})` };
      }

      const items = await t.all<OrderItem>(
        "SELECT * FROM order_items WHERE order_id = ?",
        [orderId],
      );

      for (const it of items) {
        if (it.is_fabric) {
          const r = await t.run(
            "UPDATE fabric_colours SET stock_meters = stock_meters - ? WHERE product_slug = ? AND name = ? AND stock_meters >= ?",
            [it.qty, it.product_slug, it.colour ?? "", it.qty],
          );
          if (r.count === 0) {
            throw new Error(`Insufficient stock for ${it.product_slug} (${it.colour ?? "—"}).`);
          }
          // MAX(0,…) is SQLite-scalar / PG-aggregate — use a portable CASE.
          await t.run(
            `UPDATE fabric_meta
               SET stock_meters_total = CASE
                 WHEN stock_meters_total - ? < 0 THEN 0
                 ELSE stock_meters_total - ?
               END
             WHERE product_slug = ?`,
            [it.qty, it.qty, it.product_slug],
          );
        } else {
          const r = await t.run(
            "UPDATE inventory SET stock = stock - ? WHERE product_slug = ? AND size = ? AND stock >= ?",
            [it.qty, it.product_slug, it.size ?? "", it.qty],
          );
          if (r.count === 0) {
            throw new Error(`Insufficient stock for ${it.product_slug} (size ${it.size ?? "—"}).`);
          }
          // Sync oos_flag so admin UI reflects true state
          await t.run(
            "UPDATE inventory SET oos_flag = CASE WHEN stock <= 0 THEN 1 ELSE 0 END WHERE product_slug = ? AND size = ?",
            [it.product_slug, it.size ?? ""],
          );
        }
      }

      // Order row already transitioned by the atomic claim above.

      if (order.promo_code) {
        await t.run(
          "UPDATE promotions SET usage_count = usage_count + 1 WHERE code = ?",
          [order.promo_code],
        );
        // Mark first-order claim as used (no-op if this wasn't a first-order promo)
        await t.run(
          "UPDATE first_order_claims SET status = 'used' WHERE order_id = ? AND status = 'pending'",
          [orderId],
        );
      }

      await t.run(
        "UPDATE customers SET total_orders = total_orders + 1, total_spent = total_spent + ? WHERE id = ?",
        [order.total, order.customer_id],
      );

      await t.run(
        `UPDATE payments SET status = 'paid',
           provider_payment_id = COALESCE(?, provider_payment_id),
           updated_at = CURRENT_TIMESTAMP
         WHERE order_id = ?`,
        [meta.providerPaymentId, orderId],
      );

      return { ok: true, alreadyPaid: false };
    });
  } catch (err) {
    return { ok: false, error: (err as Error).message || "Could not fulfil order." };
  }
}

// ── Shipping / tracking ──────────────────────────────────────────────────────

export async function listCouriers(): Promise<Courier[]> {
  try {
    return await sql.all<Courier>("SELECT code, name, url_pattern FROM couriers ORDER BY name", []);
  } catch {
    return [];
  }
}

/**
 * Mark an order as shipped with courier tracking info.
 * Validates: order exists, is in a shippable state, and tracking number is non-empty.
 */
export async function shipOrder(args: {
  id: string;
  courier_code: string;
  tracking_number: string;
  tracking_url_override?: string;
}): Promise<{ ok: true } | { ok: false; error: string }> {
  const { id, courier_code, tracking_number, tracking_url_override } = args;

  if (!tracking_number.trim()) {
    return { ok: false, error: "Tracking number (AWB) is required." };
  }

  // Resolve courier name and tracking URL
  const courier = await sql.get<Courier>(
    "SELECT code, name, url_pattern FROM couriers WHERE code = ?", [courier_code],
  );
  if (!courier) {
    return { ok: false, error: `Unknown courier: "${courier_code}".` };
  }
  let tracking_url = tracking_url_override?.trim() || "";
  if (!tracking_url && courier.url_pattern) {
    tracking_url = courier.url_pattern.replace("{awb}", encodeURIComponent(tracking_number.trim()));
  }

  // Atomic: only transitions if status is still shippable (prevents TOCTOU race)
  const result = await sql.run(
    `UPDATE orders SET
       status = 'shipped',
       courier_name = ?,
       tracking_number = ?,
       tracking_url = ?,
       shipped_at = CURRENT_TIMESTAMP,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status IN ('confirmed', 'in_atelier')`,
    [courier.name, tracking_number.trim(), tracking_url || null, id],
  );

  if (result.count === 0) {
    const order = await sql.get<{ status: string }>("SELECT status FROM orders WHERE id = ?", [id]);
    if (!order) return { ok: false, error: "Order not found." };
    return { ok: false, error: `Cannot ship — order status is "${order.status}". Must be confirmed or in atelier.` };
  }

  return { ok: true };
}

/**
 * Mark an order as delivered. Only valid from "shipped" status.
 */
export async function markDelivered(id: string): Promise<{ ok: true } | { ok: false; error: string }> {
  // Atomic: only transitions if status is still 'shipped' (prevents TOCTOU race)
  const result = await sql.run(
    `UPDATE orders SET
       status = 'fulfilled',
       delivered_at = CURRENT_TIMESTAMP,
       updated_at = CURRENT_TIMESTAMP
     WHERE id = ? AND status = 'shipped'`,
    [id],
  );

  if (result.count === 0) {
    const order = await sql.get<{ status: string }>("SELECT status FROM orders WHERE id = ?", [id]);
    if (!order) return { ok: false, error: "Order not found." };
    return { ok: false, error: `Cannot mark as delivered — order status is "${order.status}".` };
  }

  return { ok: true };
}

/**
 * Marks a still-pending order's payment as failed (gateway reported
 * payment.failed). Never touches a paid order and never decrements stock.
 */
/**
 * Atomically claims an unpaid order for an automatic refund (money captured
 * but the order can't be fulfilled, e.g. stock ran out mid-payment). Only one
 * caller wins — the client callback and the webhook can both hit this for the
 * same payment, and exactly one of them must issue the refund.
 */
export async function claimOrderForAutoRefund(
  orderId: string,
): Promise<{ prevStatus: string } | null> {
  return sql.tx(async (t) => {
    const prev = await t.get<{ status: string }>(
      "SELECT status FROM orders WHERE id = ? AND payment_status IN ('pending','failed')",
      [orderId],
    );
    if (!prev) return null;
    // Portable compare-and-set (no driver-specific FOR UPDATE — see the note
    // above fulfilOrderPaid): the update only lands if neither status moved
    // since the read, so exactly one racing caller wins and the status we
    // remember is the one we overwrote.
    const r = await t.run(
      "UPDATE orders SET status = 'cancelled', payment_status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = ? AND payment_status IN ('pending','failed')",
      [orderId, prev.status],
    );
    if (r.count === 0) return null;
    await t.run(
      "DELETE FROM first_order_claims WHERE order_id = ? AND status = 'pending'",
      [orderId],
    );
    return { prevStatus: prev.status };
  });
}

/** Undoes a claim when the refund call itself failed, so the order isn't shown
 *  as refunded/cancelled while the customer's money is still held. */
export async function revertAutoRefundClaim(orderId: string, prevStatus: string): Promise<void> {
  await sql.run(
    "UPDATE orders SET status = ?, payment_status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND payment_status = 'refunded' AND status = 'cancelled'",
    [prevStatus, orderId],
  );
}

/** Reflects a full refund issued from the Razorpay dashboard. Fulfilment status
 *  is left alone — whether to cancel or recall the shipment is the admin's call. */
/**
 * Records one refund against an order's payment — from the Razorpay webhook,
 * the console, or an automatic out-of-stock refund. Idempotent per refund id;
 * partial refunds add up. Once the refunded total covers the payment, the
 * payment and (if it was paid) the order become 'refunded' and the customer's
 * lifetime totals are reduced.
 */
export async function recordRefund(args: {
  orderId: string;
  refundId: string;
  amountPaise: number;
  source: "webhook" | "console" | "auto";
}): Promise<{ recorded: boolean; fullyRefunded: boolean; orderChanged: boolean }> {
  return sql.tx(async (t) => {
    const pay = await t.get<{ id: string; amount: number; refunded_paise: number }>(
      `SELECT id, amount, refunded_paise FROM payments
        WHERE order_id = ? ORDER BY (status = 'paid') DESC, created_at DESC LIMIT 1`,
      [args.orderId],
    );
    if (!pay) return { recorded: false, fullyRefunded: false, orderChanged: false };

    const ins = await t.run(
      `INSERT INTO payment_refunds (refund_id, payment_id, amount_paise, source)
       VALUES (?, ?, ?, ?) ON CONFLICT (refund_id) DO NOTHING`,
      [args.refundId, pay.id, Math.max(1, Math.round(args.amountPaise)), args.source],
    );
    let refunded = Number(pay.refunded_paise);
    if (ins.count === 1) {
      refunded += Math.max(1, Math.round(args.amountPaise));
      await t.run(
        "UPDATE payments SET refunded_paise = ?, updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [refunded, pay.id],
      );
    }
    const full = refunded >= Math.round(Number(pay.amount) * 100);
    let orderChanged = false;
    if (full) {
      await t.run(
        "UPDATE payments SET status = 'refunded', updated_at = CURRENT_TIMESTAMP WHERE id = ?",
        [pay.id],
      );
      const o = await t.get<{ total: number; customer_id: number }>(
        `UPDATE orders SET payment_status = 'refunded', updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND payment_status = 'paid' RETURNING total, customer_id`,
        [args.orderId],
      );
      if (o) {
        orderChanged = true;
        await t.run(
          `UPDATE customers SET total_orders = GREATEST(0, total_orders - 1),
                                total_spent = GREATEST(0, total_spent - ?) WHERE id = ?`,
          [o.total, o.customer_id],
        );
      }
    }
    return { recorded: ins.count === 1, fullyRefunded: full, orderChanged };
  });
}

/**
 * Console refund lock: flips the order's paid payment row to 'refunded' so a
 * double click can't refund twice. Returns the row, or null if there is no
 * paid payment (already refunded / never paid). Undo with releaseRefundClaim.
 */
export async function claimPaymentForRefund(orderId: string): Promise<{
  id: string; provider: string; provider_payment_id: string | null; amount: number; refunded_paise: number;
} | null> {
  return sql.get(
    `UPDATE payments SET status = 'refunded', updated_at = CURRENT_TIMESTAMP
      WHERE id = (SELECT id FROM payments WHERE order_id = ? AND status = 'paid'
                   ORDER BY created_at DESC LIMIT 1)
        AND status = 'paid'
      RETURNING id, provider, provider_payment_id, amount, refunded_paise`,
    [orderId],
  );
}

export async function releaseRefundClaim(paymentId: string): Promise<void> {
  await sql.run(
    "UPDATE payments SET status = 'paid', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND status = 'refunded'",
    [paymentId],
  );
}

export async function markOrderPaymentFailed(orderId: string): Promise<void> {
  await sql.tx(async (t) => {
    await t.run(
      "UPDATE orders SET payment_status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE id = ? AND payment_status = 'pending'",
      [orderId],
    );
    await t.run(
      "UPDATE payments SET status = 'failed', updated_at = CURRENT_TIMESTAMP WHERE order_id = ? AND status = 'created'",
      [orderId],
    );
    // Release first-order claim so the customer can try again
    await t.run(
      "DELETE FROM first_order_claims WHERE order_id = ? AND status = 'pending'",
      [orderId],
    );
  });
}
