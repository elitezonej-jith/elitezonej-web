import "server-only";
import { sql } from "../../admin/db";
import { markOrderPaymentFailed } from "../../admin/repos/orders";
import { logAudit } from "../../admin/repos/audit";
import {
  amountMatches,
  captureRazorpayPayment,
  fetchRazorpayOrderPayments,
  razorpayConfigured,
} from "./razorpay";
import { settleCapturedPayment } from "./settle";

/**
 * Payment reconciliation sweep — the safety net under the checkout callback
 * and the Razorpay webhook.
 *
 * A shopper can pay and close the tab before the callback runs; if the
 * webhook is also missing (misconfigured, as it was on the live site), the
 * money is taken but the order stays "pending" forever. This sweep asks
 * Razorpay directly about every unsettled Razorpay order and:
 *   - captured payment      → settles it exactly like the callback/webhook
 *                             (same idempotent settleCapturedPayment);
 *   - authorized payment    → captures it first (never treat as paid before);
 *   - amount/currency wrong → logs for review, never fulfils;
 *   - nothing paid and the order is older than PENDING_ORDER_EXPIRY_HOURS
 *                           → expires it (cancelled, payment failed).
 * Safe to run concurrently with the callback/webhook and with itself.
 */

const MIN_AGE_MINUTES = 10; // give the callback and webhook a chance first
const BATCH = 25;

export type ReconcileResult = {
  skipped?: "razorpay_not_configured";
  checked: number;
  settled: number;
  mismatches: number;
  expired: number;
  attention: number;
  errors: number;
};

function expiryHours(): number {
  const h = Number(process.env.PENDING_ORDER_EXPIRY_HOURS ?? 168);
  return Number.isFinite(h) && h >= 24 ? h : 168;
}

export async function reconcilePayments(): Promise<ReconcileResult> {
  const out: ReconcileResult = { checked: 0, settled: 0, mismatches: 0, expired: 0, attention: 0, errors: 0 };
  if (!razorpayConfigured()) return { ...out, skipped: "razorpay_not_configured" };

  // Recent orders are re-checked every 10 min; older ones every 6 h.
  const rows = await sql.all<{
    id: string; order_id: string; provider_order_id: string; amount: number; currency: string;
    created_at: string; order_status: string;
  }>(
    `SELECT p.id, p.order_id, p.provider_order_id, p.amount, p.currency,
            o.created_at, o.status AS order_status
       FROM payments p
       JOIN orders o ON o.id = p.order_id
      WHERE p.provider = 'razorpay'
        AND p.status IN ('created', 'failed')
        AND p.provider_order_id IS NOT NULL
        AND o.payment_status IN ('pending', 'failed')
        AND o.created_at < now() - make_interval(mins => ?)
        AND o.created_at > now() - interval '90 days'
        -- expired/cancelled orders: keep watching 30 days for a late payment
        AND (o.status <> 'cancelled' OR o.updated_at > now() - interval '30 days')
        AND (p.last_checked_at IS NULL OR p.last_checked_at < now() -
              CASE WHEN o.created_at > now() - interval '1 day'
                   THEN interval '10 minutes' ELSE interval '6 hours' END)
      ORDER BY p.last_checked_at NULLS FIRST, o.created_at
      LIMIT ?`,
    [MIN_AGE_MINUTES, BATCH],
  );

  for (const row of rows) {
    const attempts = await fetchRazorpayOrderPayments(row.provider_order_id);
    if (!attempts) {
      out.errors++;
      continue; // Razorpay unreachable — try again next run
    }
    out.checked++;
    await sql.run("UPDATE payments SET last_checked_at = now() WHERE id = ?", [row.id]);

    const money =
      attempts.find((a) => a.status === "captured") ?? attempts.find((a) => a.status === "authorized");

    if (money) {
      if (!amountMatches(row.amount, money.amount) || money.currency !== row.currency) {
        out.mismatches++;
        await logAudit({
          user_id: null,
          action: "payment_amount_mismatch_sweep",
          entity: "order",
          entity_id: row.order_id,
          payload: {
            payment_id: money.id,
            expected_paise: Math.round(Number(row.amount) * 100),
            gateway_paise: money.amount,
            gateway_currency: money.currency,
          },
        });
        continue;
      }
      let status = money.status;
      if (status === "authorized") {
        status = (await captureRazorpayPayment(money.id, money.amount)) ?? "authorized";
      }
      if (status !== "captured") {
        out.errors++;
        continue;
      }
      const r = await settleCapturedPayment({ orderId: row.order_id, paymentId: money.id, source: "sweep" });
      if (r.kind === "paid" && !r.alreadyPaid) out.settled++;
      if (r.kind === "closed" || r.kind === "refund_failed") out.attention++;
      if (r.kind === "retry") out.errors++;
      await logAudit({
        user_id: null,
        action: r.kind === "paid" ? "order_paid_sweep" : `payment_sweep_${r.kind}`,
        entity: "order",
        entity_id: row.order_id,
        payload: { payment_id: money.id, result: r.kind, error: "error" in r ? r.error : undefined },
      });
      continue;
    }

    // No money taken. Expire abandoned checkouts so they stop showing as
    // "awaiting payment"; a payment that still arrives later is refunded
    // automatically (fulfilOrderPaid refuses cancelled orders).
    const ageHours = (Date.now() - new Date(row.created_at).getTime()) / 3_600_000;
    if (ageHours >= expiryHours() && row.order_status === "new") {
      await markOrderPaymentFailed(row.order_id);
      const r = await sql.run(
        `UPDATE orders SET status = 'cancelled', updated_at = CURRENT_TIMESTAMP
          WHERE id = ? AND status = 'new' AND payment_status IN ('pending', 'failed')`,
        [row.order_id],
      );
      if (r.count === 1) {
        out.expired++;
        await logAudit({
          user_id: null,
          action: "order_expired_unpaid",
          entity: "order",
          entity_id: row.order_id,
          payload: { attempts: attempts.length, age_hours: Math.round(ageHours) },
        });
      }
    }
  }
  return out;
}
