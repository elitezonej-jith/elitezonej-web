import "server-only";
import { sql } from "../db";

/**
 * Owner-only reconciliation report: everything where orders, payments and the
 * gateway disagree, or money needs a human decision. Read-only. Shown on the
 * Finance page so problems surface without anyone running a query.
 */
export type ReconIssue = {
  severity: "high" | "medium";
  kind: string;
  orderId: string | null;
  detail: string;
  amount: number | null; // rupees
  at: string | null;
};

const ATTENTION_ACTIONS = [
  "payment_amount_mismatch",
  "payment_amount_mismatch_webhook",
  "payment_amount_mismatch_sweep",
  "auto_refund_failed",
  "refund_failed_console",
  "payment_on_closed_order",
  "payment_sweep_closed",
  "payment_sweep_refund_failed",
  "order_paid_webhook_failed",
];

const ACTION_TEXT: Record<string, string> = {
  payment_amount_mismatch: "Gateway amount differs from the order (checkout)",
  payment_amount_mismatch_webhook: "Gateway amount differs from the order (webhook)",
  payment_amount_mismatch_sweep: "Gateway amount differs from the order (reconciliation)",
  auto_refund_failed: "Automatic refund failed — refund manually in Razorpay",
  refund_failed_console: "Refund from the console failed",
  payment_on_closed_order: "Money arrived for an order that is already closed",
  payment_sweep_closed: "Money arrived for an order that is already closed",
  payment_sweep_refund_failed: "Automatic refund failed — refund manually in Razorpay",
  order_paid_webhook_failed: "Webhook could not confirm a paid order",
};

export async function getReconciliationIssues(): Promise<ReconIssue[]> {
  const issues: ReconIssue[] = [];

  const [stale, paidNoPayment, amountDiff, cancelledPaid, events] = await Promise.all([
    // Online orders whose money may be stuck: the sweep checks these every
    // 10 min; anything still here after a day needs a look in Razorpay.
    sql.all<{ id: string; total: number; created_at: string; provider_order_id: string }>(
      `SELECT o.id, o.total, o.created_at, p.provider_order_id
         FROM orders o JOIN payments p ON p.order_id = o.id
        WHERE p.provider = 'razorpay' AND o.payment_status IN ('pending', 'failed')
          AND o.status <> 'cancelled' AND o.created_at < now() - interval '1 day'
        ORDER BY o.created_at`,
    ),
    sql.all<{ id: string; total: number; created_at: string }>(
      `SELECT o.id, o.total, o.created_at FROM orders o
        WHERE o.payment_status = 'paid'
          AND NOT EXISTS (SELECT 1 FROM payments p WHERE p.order_id = o.id AND p.status = 'paid')`,
    ),
    sql.all<{ id: string; total: number; amount: number; created_at: string }>(
      `SELECT o.id, o.total, p.amount, o.created_at FROM orders o JOIN payments p ON p.order_id = o.id
        WHERE o.payment_status = 'paid' AND p.status = 'paid' AND p.amount <> o.total`,
    ),
    sql.all<{ id: string; total: number; updated_at: string }>(
      `SELECT id, total, updated_at FROM orders WHERE status = 'cancelled' AND payment_status = 'paid'`,
    ),
    sql.all<{ action: string; entity_id: string | null; created_at: string }>(
      `SELECT action, entity_id, created_at FROM audit_log
        WHERE action IN (${ATTENTION_ACTIONS.map(() => "?").join(", ")})
          AND created_at > now() - interval '30 days'
        ORDER BY created_at DESC LIMIT 50`,
      ATTENTION_ACTIONS,
    ),
  ]);

  for (const r of stale) {
    issues.push({
      severity: "high", kind: "unconfirmed_online_payment", orderId: r.id,
      detail: `Online order still unpaid after a day — check ${r.provider_order_id} in Razorpay`,
      amount: Number(r.total), at: r.created_at,
    });
  }
  for (const r of paidNoPayment) {
    issues.push({
      severity: "medium", kind: "paid_without_payment_record", orderId: r.id,
      detail: "Order is marked paid but has no paid payment record",
      amount: Number(r.total), at: r.created_at,
    });
  }
  for (const r of amountDiff) {
    issues.push({
      severity: "medium", kind: "amount_differs", orderId: r.id,
      detail: `Payment ₹${Number(r.amount).toLocaleString("en-IN")} ≠ order total`,
      amount: Number(r.total), at: r.created_at,
    });
  }
  for (const r of cancelledPaid) {
    issues.push({
      severity: "high", kind: "cancelled_but_paid", orderId: r.id,
      detail: "Cancelled but still holding the payment — refund it from the order page",
      amount: Number(r.total), at: r.updated_at,
    });
  }
  for (const e of events) {
    issues.push({
      severity: "high", kind: e.action, orderId: e.entity_id,
      detail: ACTION_TEXT[e.action] ?? e.action, amount: null, at: e.created_at,
    });
  }

  // Webhook health: online payments in the last 30 days but no payment
  // webhook received — the webhook is missing or its secret is wrong.
  const wh = await sql.get<{ online_paid: number | string; hooks: number | string; last: string | null }>(
    `SELECT (SELECT COUNT(*) FROM orders o JOIN payments p ON p.order_id = o.id
              WHERE p.provider = 'razorpay' AND p.status IN ('paid', 'refunded')
                AND o.created_at > now() - interval '30 days') AS online_paid,
            (SELECT COUNT(*) FROM webhook_events
              WHERE provider = 'razorpay' AND event_type <> 'preflight.check'
                AND received_at > now() - interval '30 days') AS hooks,
            (SELECT MAX(received_at) FROM webhook_events
              WHERE provider = 'razorpay' AND event_type <> 'preflight.check') AS last`,
  );
  if (Number(wh?.online_paid) > 0 && Number(wh?.hooks) === 0) {
    issues.unshift({
      severity: "high", kind: "webhook_silent", orderId: null,
      detail:
        `${wh?.online_paid} online payment(s) in 30 days but no Razorpay webhook received` +
        (wh?.last ? ` (last one ${String(wh.last).slice(0, 10)})` : " (ever)") +
        ". Check the webhook URL, its events and RAZORPAY_WEBHOOK_SECRET in the Razorpay dashboard.",
      amount: null, at: null,
    });
  }

  return issues.sort((a, b) => (a.severity === b.severity ? 0 : a.severity === "high" ? -1 : 1));
}
