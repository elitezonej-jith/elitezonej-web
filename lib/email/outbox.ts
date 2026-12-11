import "server-only";
import { sql } from "../admin/db";
import { emailConfigured, sendEmail } from "./send";
import { orderAlert, orderConfirmation, orderShipped, type EmailOrder, type Rendered } from "./templates";

/**
 * Sends rows queued in `email_outbox` (filled by the orders trigger in
 * migrations/0016_email_outbox.sql).
 *
 *  - Claim: rows are claimed with FOR UPDATE SKIP LOCKED and moved to
 *    'sending', so concurrent runs never pick the same row.
 *  - Retry: failures go back to 'pending' with exponential backoff
 *    (1, 2, 4 … 60 min); after MAX_ATTEMPTS a row becomes 'failed'.
 *  - Crash safety: a row stuck in 'sending' for 10 min is released.
 *  - Duplicates: Resend idempotency key per row.
 *
 * Driven by the in-process scheduler (lib/email/scheduler.ts) and, optionally,
 * an external cron calling /api/cron/email-outbox.
 */

const MAX_ATTEMPTS = 8;
const BATCH = 10;

type Row = { id: number | string; kind: "order_confirmation" | "order_alert" | "order_shipped"; order_id: string; attempts: number };

export type OutboxRunResult = { claimed: number; sent: number; failed: number; skipped?: string };

async function loadOrder(orderId: string): Promise<EmailOrder | null> {
  const o = await sql.get<Omit<EmailOrder, "items">>(
    `SELECT id, created_at, email, phone, ship_name, ship_line1, ship_line2, ship_city, ship_state,
            ship_pincode, subtotal, discount, shipping, tax, total, promo_code,
            courier_name, tracking_number, tracking_url
       FROM orders WHERE id = ?`,
    [orderId],
  );
  if (!o) return null;
  const items = await sql.all<EmailOrder["items"][number]>(
    `SELECT COALESCE(p.name, oi.product_slug) AS name, oi.size, oi.colour, oi.qty, oi.unit_price
       FROM order_items oi LEFT JOIN products p ON p.slug = oi.product_slug
      WHERE oi.order_id = ? ORDER BY oi.id`,
    [orderId],
  );
  const num = (v: unknown) => Number(v) || 0;
  return {
    ...o,
    subtotal: num(o.subtotal), discount: num(o.discount), shipping: num(o.shipping),
    tax: num(o.tax), total: num(o.total),
    items: items.map((i) => ({ ...i, qty: num(i.qty), unit_price: num(i.unit_price) })),
  };
}

/** Shop-owner recipients: ORDER_ALERT_EMAILS (comma-separated), else the
 *  business email from console settings. */
async function ownerRecipients(): Promise<string[]> {
  const fromEnv = (process.env.ORDER_ALERT_EMAILS ?? "")
    .split(",").map((s) => s.trim()).filter(Boolean);
  if (fromEnv.length) return fromEnv;
  const r = await sql.get<{ value: string }>(
    "SELECT value FROM settings WHERE key IN ('business_email', 'contact_email') AND value <> '' ORDER BY key LIMIT 1",
  );
  return r?.value ? [r.value] : [];
}

async function render(row: Row): Promise<{ to: string[]; mail: Rendered } | null> {
  const order = await loadOrder(row.order_id);
  if (!order) return null;
  switch (row.kind) {
    case "order_confirmation":
      return order.email ? { to: [order.email], mail: orderConfirmation(order) } : null;
    case "order_shipped":
      return order.email ? { to: [order.email], mail: orderShipped(order) } : null;
    case "order_alert": {
      const to = await ownerRecipients();
      return to.length ? { to, mail: orderAlert(order) } : null;
    }
  }
}

function backoffMinutes(attempts: number): number {
  return Math.min(60, 2 ** Math.max(0, attempts - 1));
}

export async function processEmailOutbox(): Promise<OutboxRunResult> {
  if (!emailConfigured()) return { claimed: 0, sent: 0, failed: 0, skipped: "RESEND_API_KEY not set" };

  // Release rows orphaned by a crash mid-send.
  await sql.run(
    `UPDATE email_outbox SET status = 'pending', locked_at = NULL
      WHERE status = 'sending' AND locked_at < now() - interval '10 minutes'`,
  );

  const claimed = (
    await sql.run(
      `UPDATE email_outbox SET status = 'sending', locked_at = now(), attempts = attempts + 1
        WHERE id IN (
          SELECT id FROM email_outbox
           WHERE status = 'pending' AND next_attempt_at <= now()
           ORDER BY id
           LIMIT ${BATCH}
           FOR UPDATE SKIP LOCKED)
        RETURNING id, kind, order_id, attempts`,
    )
  ).rows as unknown as Row[];

  let sent = 0;
  let failed = 0;
  for (const row of claimed) {
    try {
      const out = await render(row);
      if (!out) {
        // Nothing to send (no recipient / order gone) — close it out.
        await sql.run(
          `UPDATE email_outbox SET status = 'failed', last_error = ?, locked_at = NULL WHERE id = ?`,
          ["no recipient", row.id],
        );
        failed++;
        continue;
      }
      await sendEmail({
        to: out.to,
        ...out.mail,
        idempotencyKey: `ezj-outbox-${row.id}`,
        replyTo: process.env.EMAIL_REPLY_TO || undefined,
      });
      await sql.run(
        `UPDATE email_outbox SET status = 'sent', sent_at = now(), last_error = NULL, locked_at = NULL WHERE id = ?`,
        [row.id],
      );
      sent++;
    } catch (err) {
      const attempts = Number(row.attempts);
      const terminal = attempts >= MAX_ATTEMPTS;
      await sql.run(
        `UPDATE email_outbox
            SET status = ?, last_error = ?, locked_at = NULL,
                next_attempt_at = now() + (? || ' minutes')::interval
          WHERE id = ?`,
        [terminal ? "failed" : "pending", String((err as Error).message).slice(0, 500), String(backoffMinutes(attempts)), row.id],
      );
      failed++;
      console.error(`[email-outbox] ${row.kind} for ${row.order_id} attempt ${attempts} failed:`, (err as Error).message);
    }
  }
  return { claimed: claimed.length, sent, failed };
}
