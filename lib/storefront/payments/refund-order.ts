import "server-only";
import { claimPaymentForRefund, recordRefund, releaseRefundClaim } from "../../admin/repos/orders";
import { logAudit } from "../../admin/repos/audit";
import { refundRazorpayPayment } from "./razorpay";

export type RefundOutcome =
  | { ok: true; provider: string; refundId: string; amountPaise: number }
  | { ok: false; error: string };

/**
 * Refunds what is left of an order's paid payment, from the console.
 *   Razorpay  → full refund through the Razorpay API (money goes back to the
 *               customer's card/UPI; the refund.processed webhook later
 *               re-records the same refund id as a no-op).
 *   offline   → walk-in cash / UPI: records that the shop handed it back.
 * The payment row is claimed first, so a double click can't refund twice;
 * if Razorpay rejects the refund the claim is released and nothing changes.
 */
export async function refundOrderPayment(orderId: string, userId: number): Promise<RefundOutcome> {
  const claim = await claimPaymentForRefund(orderId);
  if (!claim) return { ok: false, error: "This order has no paid payment to refund (already refunded?)." };

  const remaining = Math.round(Number(claim.amount) * 100) - Number(claim.refunded_paise);
  if (remaining <= 0) {
    await recordRefund({ orderId, refundId: `settle:${claim.id}`, amountPaise: 1, source: "console" });
    return { ok: false, error: "This payment is already fully refunded." };
  }

  let refundId: string;
  if (claim.provider === "razorpay") {
    if (!claim.provider_payment_id) {
      await releaseRefundClaim(claim.id);
      return { ok: false, error: "No Razorpay payment id on record — refund it from the Razorpay dashboard." };
    }
    const r = await refundRazorpayPayment(claim.provider_payment_id, { order_id: orderId, reason: "console_refund" });
    if ("error" in r) {
      await releaseRefundClaim(claim.id);
      await logAudit({
        user_id: userId,
        action: "refund_failed_console",
        entity: "order",
        entity_id: orderId,
        payload: { payment_id: claim.provider_payment_id, error: r.error },
      });
      return { ok: false, error: `Razorpay refused the refund: ${r.error}` };
    }
    refundId = r.id;
  } else {
    refundId = `manual:${orderId}:${Date.now()}`;
  }

  await recordRefund({ orderId, refundId, amountPaise: remaining, source: "console" });
  await logAudit({
    user_id: userId,
    action: "order_refunded_console",
    entity: "order",
    entity_id: orderId,
    payload: { provider: claim.provider, refund_id: refundId, refund_paise: remaining },
  });
  return { ok: true, provider: claim.provider, refundId, amountPaise: remaining };
}
