"use server";
import { revalidatePath } from "next/cache";
import { z } from "zod";
import { randomUUID } from "node:crypto";
import { requireUser } from "../../../lib/admin/session";
import { sql } from "../../../lib/admin/db";
import { logAudit } from "../../../lib/admin/repos/audit";
import { bustInventory, bustProducts } from "../../../lib/storefront/cache";
import { moveStock } from "../../../lib/admin/repos/stock";

const ItemSchema = z.object({
  product_slug: z.string().min(1),
  product_name: z.string().min(1),
  size: z.string().nullable(),
  colour: z.string().nullable(),
  qty: z.number().positive(),
  unit_price: z.number().min(0),
  is_fabric: z.boolean(),
});

const WalkInSchema = z.object({
  customer_name: z.string().min(1, "Customer name is required"),
  customer_phone: z.string().min(5, "Phone number is required"),
  customer_email: z.string().email().optional().or(z.literal("")),
  items: z.array(ItemSchema).min(1, "Add at least one item"),
  subtotal: z.number().min(0),
  discount: z.number().min(0),
  tax: z.number().min(0),
  total: z.number().positive("The order total must be more than ₹0."),
  payment_method: z.enum(["cash", "card", "upi", "pending"]),
  notes: z.string().optional(),
});

export type WalkInState = { error?: string; orderId?: string };

export async function createWalkInOrderAction(_prev: WalkInState, fd: FormData): Promise<WalkInState> {
  const me = await requireUser("/studio/login");

  // Parse the JSON payload from hidden input
  let data: unknown;
  try {
    data = JSON.parse(String(fd.get("payload") ?? "{}"));
  } catch {
    return { error: "Invalid form data." };
  }

  const parsed = WalkInSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please review the form." };
  }

  const v = parsed.data;

  // Generate email placeholder for walk-in customers without email
  const email = v.customer_email || `walkin-${v.customer_phone.replace(/\D/g, "")}@placeholder.local`;

  // Upsert customer by phone (for walk-in, phone is the primary identifier)
  const nameParts = v.customer_name.trim().split(/\s+/);
  const firstName = nameParts[0] || "Walk-in";
  const lastName = nameParts.slice(1).join(" ") || "";

  const customerId = await sql.tx(async (t) => {
    // Try to find existing customer by phone
    const existing = await t.get<{ id: number }>(
      "SELECT id FROM customers WHERE phone = ?",
      [v.customer_phone],
    );
    if (existing) {
      // Update name if changed
      await t.run(
        "UPDATE customers SET first_name = ?, last_name = ? WHERE id = ?",
        [firstName, lastName, existing.id],
      );
      return existing.id;
    }
    // Try by email (if real email provided)
    if (v.customer_email) {
      const byEmail = await t.get<{ id: number }>(
        "SELECT id FROM customers WHERE email = ?",
        [v.customer_email],
      );
      if (byEmail) {
        await t.run(
          "UPDATE customers SET first_name = ?, last_name = ?, phone = ? WHERE id = ?",
          [firstName, lastName, v.customer_phone, byEmail.id],
        );
        return byEmail.id;
      }
    }
    // Create new
    const result = await t.get<{ id: number }>(
      "INSERT INTO customers (email, first_name, last_name, phone) VALUES (?, ?, ?, ?) RETURNING id",
      [email, firstName, lastName, v.customer_phone],
    );
    return result?.id ?? 0;
  });

  if (!customerId) return { error: "Failed to create customer record." };

  // Generate order ID
  const orderId = `EZJ-${randomUUID().replace(/-/g, "").slice(0, 8).toUpperCase()}`;
  const paymentStatus = v.payment_method === "pending" ? "pending" : "paid";
  const orderStatus = paymentStatus === "paid" ? "confirmed" : "new";
  const noteText = [
    `Walk-in · ${v.payment_method.toUpperCase()}`,
    v.notes ? v.notes : null,
  ].filter(Boolean).join(" · ");

  // One transaction for the whole sale: the order, its lines, the payment
  // record, the stock movement and the customer's totals all land together
  // or not at all.
  await sql.tx(async (t) => {
    await t.run(
      `INSERT INTO orders (
         id, customer_id, status, payment_status, subtotal, discount, shipping,
         tax, total, currency, promo_code, email, phone, ship_name, ship_line1,
         ship_line2, ship_city, ship_state, ship_pincode, ship_country, notes
       ) VALUES (?, ?, ?, ?, ?, ?, 0, ?, ?, 'INR', NULL, ?, ?, ?, '', '', '', '', '', 'India', ?)`,
      [
        orderId, customerId, orderStatus, paymentStatus,
        v.subtotal, v.discount, v.tax, v.total,
        email, v.customer_phone, v.customer_name, noteText,
      ],
    );

    // Order lines (with per-item GST snapshot from the product's gst_rate)
    for (const item of v.items) {
      const prod = await t.get<{ gst_rate: number }>(
        "SELECT gst_rate FROM products WHERE slug = ?",
        [item.product_slug],
      );
      const gstRate = prod?.gst_rate ?? 5;
      const gstAmount = Math.round((item.unit_price * item.qty * gstRate) / 100);
      await t.run(
        `INSERT INTO order_items (order_id, product_slug, qty, unit_price, size, colour, is_fabric, gst_rate, gst_amount)
         VALUES (?, ?, ?, ?, ?, ?, ?, ?, ?)`,
        [orderId, item.product_slug, item.qty, item.unit_price, item.size, item.colour, item.is_fabric ? 1 : 0, gstRate, gstAmount],
      );
    }

    // Payment record — cash / UPI / card taken at the counter, or "created"
    // when the customer will pay later. Every order has one to reconcile.
    const method = v.payment_method === "pending" ? null : v.payment_method;
    await t.run(
      `INSERT INTO payments (id, order_id, provider, provider_order_id, provider_payment_id, amount, currency, status, method)
       VALUES (?, ?, 'offline', NULL, ?, ?, 'INR', ?, ?)`,
      [
        `pay_${randomUUID().replace(/-/g, "").slice(0, 20)}`, orderId,
        method ? `walkin:${method}` : null, v.total, paymentStatus === "paid" ? "paid" : "created", method,
      ],
    );

    // The goods leave the shop now, paid or not (bespoke lines have no stock).
    // Never blocks the sale: stock is clamped at zero.
    await moveStock(t, v.items, -1);

    // Lifetime totals count paid orders only (a later edit to "paid" adds it).
    if (paymentStatus === "paid") {
      await t.run(
        "UPDATE customers SET total_orders = total_orders + 1, total_spent = total_spent + ? WHERE id = ?",
        [v.total, customerId],
      );
    }
  });

  // Audit
  await logAudit({
    user_id: me.id,
    action: "create_walkin_order",
    entity: "order",
    entity_id: orderId,
    payload: { payment_method: v.payment_method, items: v.items.length, total: v.total },
  });

  bustInventory();
  bustProducts();
  revalidatePath("/studio/orders");
  revalidatePath("/studio/inventory");

  // Return the order ID — client will navigate to invoice
  return { orderId };
}

// ── Edit existing walk-in order ──────────────────────────────────────────────

const UpdateWalkInSchema = z.object({
  order_id: z.string().min(1, "Order ID is required"),
  customer_name: z.string().min(1, "Customer name is required"),
  customer_phone: z.string().min(5, "Phone number is required"),
  customer_email: z.string().email().optional().or(z.literal("")),
  items: z.array(ItemSchema).min(1, "Add at least one item"),
  subtotal: z.number().min(0),
  discount: z.number().min(0),
  tax: z.number().min(0),
  total: z.number().positive("The order total must be more than ₹0."),
  payment_method: z.enum(["cash", "card", "upi", "pending"]),
  notes: z.string().optional(),
});

export type UpdateWalkInState = { error?: string; success?: boolean };

export async function updateWalkInOrderAction(_prev: UpdateWalkInState, fd: FormData): Promise<UpdateWalkInState> {
  const me = await requireUser("/studio/login");

  let data: unknown;
  try {
    data = JSON.parse(String(fd.get("payload") ?? "{}"));
  } catch {
    return { error: "Invalid form data." };
  }

  const parsed = UpdateWalkInSchema.safeParse(data);
  if (!parsed.success) {
    return { error: parsed.error.issues[0]?.message ?? "Please review the form." };
  }

  const v = parsed.data;
  const email = v.customer_email || `walkin-${v.customer_phone.replace(/\D/g, "")}@placeholder.local`;
  const paymentStatus = v.payment_method === "pending" ? "pending" : "paid";

  // Only open walk-in orders can be edited here. Online orders were priced
  // and paid through checkout; refunded / cancelled / shipped orders are
  // closed (editing them would rewrite money already settled).
  const current = await sql.get<{ status: string; payment_status: string; notes: string | null }>(
    "SELECT status, payment_status, notes FROM orders WHERE id = ?",
    [v.order_id],
  );
  if (!current) return { error: "Order not found." };
  if (!(current.notes ?? "").startsWith("Walk-in")) {
    return { error: "Only walk-in orders can be edited here." };
  }
  if (["cancelled", "shipped", "fulfilled"].includes(current.status) || current.payment_status === "refunded") {
    return { error: "This order is closed (cancelled, shipped or refunded) and can't be edited." };
  }

  const noteText = [
    `Walk-in · ${v.payment_method.toUpperCase()}`,
    v.notes ? v.notes : null,
  ].filter(Boolean).join(" · ");

  const { updateOrder } = await import("../../../lib/admin/repos/orders");

  await updateOrder(v.order_id, {
    customer_name: v.customer_name,
    customer_phone: v.customer_phone,
    customer_email: email,
    items: v.items.map(it => ({
      product_slug: it.product_slug,
      product_name: it.product_name,
      size: it.size,
      colour: it.colour,
      qty: it.qty,
      unit_price: it.unit_price,
      is_fabric: it.is_fabric,
    })),
    subtotal: v.subtotal,
    discount: v.discount,
    tax: v.tax,
    total: v.total,
    payment_status: paymentStatus,
    payment_method: v.payment_method,
    notes: noteText,
  });
  bustInventory();
  bustProducts();

  await logAudit({
    user_id: me.id,
    action: "edit_walkin_order",
    entity: "order",
    entity_id: v.order_id,
    payload: { items: v.items.length, total: v.total },
  });

  revalidatePath("/studio/orders");
  revalidatePath(`/studio/orders/${v.order_id}`);
  revalidatePath(`/studio/orders/${v.order_id}/invoice`);

  return { success: true };
}
