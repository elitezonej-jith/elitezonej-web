import "server-only";
import {
  fulfilOrderPaid,
  claimOrderForAutoRefund,
  revertAutoRefundClaim,
  getOrder,
  recordRefund,
  ORDER_CANCELLED_ERROR,
  ORDER_CLOSED_ERROR,
} from "../../admin/repos/orders";
import { logAudit } from "../../admin/repos/audit";
import { refundRazorpayPayment } from "./razorpay";

export type SettleResult =
  /** Order confirmed (or already was). */
  | { kind: "paid"; alreadyPaid: boolean }
  /** Order can't be fulfilled; the customer's money has been refunded. */
  | { kind: "refunded"; reason: "out_of_stock" | "order_cancelled" }
  /** The order is already settled another way (e.g. refunded) — nothing to do,
   *  but a human should look at why money arrived for it. */
  | { kind: "closed"; error: string }
  /** Order can't be fulfilled; a concurrent callback/webhook owns the refund. */
  | { kind: "refund_in_progress" }
  /** Order can't be fulfilled and the refund call failed — retry / refund manually. */
  | { kind: "refund_failed"; error: string }
  /** Transient failure (e.g. DB unavailable) — safe to retry later. */
  | { kind: "retry"; error: string };

// fulfilOrderPaid fails this way when stock ran out between checkout and
// payment, or the order was cancelled before the money arrived. Both are
// deterministic — retrying won't help — so the money must go back.
const OUT_OF_STOCK = /^Insufficient stock/;

/**
 * Settles a payment that Razorpay has CAPTURED (money taken). Shared by the
 * client callback and the webhook so both paths behave identically:
 * fulfil the order, or — if it can no longer be fulfilled — refund in full
 * rather than keep money for an order that will never ship.
 */
export async function settleCapturedPayment(args: {
  orderId: string;
  paymentId: string;
  source: "callback" | "webhook" | "sweep";
}): Promise<SettleResult> {
  const { orderId, paymentId, source } = args;

  const r = await fulfilOrderPaid(orderId, { providerPaymentId: paymentId });
  if (r.ok) return { kind: "paid", alreadyPaid: r.alreadyPaid };
  if (r.error.startsWith(ORDER_CLOSED_ERROR)) return { kind: "closed", error: r.error };
  const cancelled = r.error === ORDER_CANCELLED_ERROR;
  if (!cancelled && !OUT_OF_STOCK.test(r.error)) return { kind: "retry", error: r.error };
  const reason = cancelled ? "order_cancelled" : "out_of_stock";

  // Exactly one of callback/webhook wins the claim and issues the refund.
  const claim = await claimOrderForAutoRefund(orderId);
  if (!claim) {
    const order = await getOrder(orderId);
    if (order?.payment_status === "paid") return { kind: "paid", alreadyPaid: true };
    return { kind: "refund_in_progress" };
  }

  const refund = await refundRazorpayPayment(paymentId, {
    order_id: orderId,
    reason: cancelled ? "order_cancelled_before_payment" : "out_of_stock_after_payment",
  });
  if ("error" in refund) {
    await revertAutoRefundClaim(orderId, claim.prevStatus);
    await logAudit({
      user_id: null,
      action: "auto_refund_failed",
      entity: "order",
      entity_id: orderId,
      payload: { source, payment_id: paymentId, stock_error: r.error, refund_error: refund.error },
    });
    return { kind: "refund_failed", error: refund.error };
  }

  await logAudit({
    user_id: null,
    action: "order_auto_refunded",
    entity: "order",
    entity_id: orderId,
    payload: { source, payment_id: paymentId, refund_id: refund.id, reason: r.error },
  });
  // Record it now; the refund.processed webhook later is a no-op (same id).
  const order = await getOrder(orderId);
  await recordRefund({
    orderId,
    refundId: refund.id,
    amountPaise: Math.round(Number(order?.total ?? 0) * 100),
    source: "auto",
  }).catch(() => {});
  return { kind: "refunded", reason };
}
