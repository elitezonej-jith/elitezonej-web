import "server-only";
import { createHmac, timingSafeEqual } from "node:crypto";

const API = "https://api.razorpay.com/v1";

function keys() {
  const id = process.env.RAZORPAY_KEY_ID;
  const secret = process.env.RAZORPAY_KEY_SECRET;
  if (!id || !secret) return null;
  return { id, secret };
}

export function razorpayConfigured(): boolean {
  return keys() != null;
}

/** Creates a Razorpay order. `amount` is rupees; converted to paise here only. */
export async function createRazorpayOrder(args: {
  amount: number;
  receipt: string;
}): Promise<{ id: string }> {
  const k = keys();
  if (!k) throw new Error("Razorpay not configured");
  const auth = Buffer.from(`${k.id}:${k.secret}`).toString("base64");
  const res = await fetch(`${API}/orders`, {
    method: "POST",
    headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
    body: JSON.stringify({
      amount: Math.round(args.amount * 100),
      currency: "INR",
      receipt: args.receipt,
      payment_capture: 1,
    }),
  });
  if (!res.ok) {
    const t = await res.text().catch(() => "");
    throw new Error(`Razorpay order failed (${res.status}): ${t.slice(0, 200)}`);
  }
  const json = (await res.json()) as { id: string };
  return { id: json.id };
}

function safeEqualHex(a: string, b: string): boolean {
  const ab = Buffer.from(a, "utf8");
  const bb = Buffer.from(b, "utf8");
  if (ab.length !== bb.length) return false;
  return timingSafeEqual(ab, bb);
}

/** Verifies the checkout callback signature: HMAC_SHA256(order_id|payment_id). */
export function verifyCheckoutSignature(args: {
  razorpayOrderId: string;
  razorpayPaymentId: string;
  signature: string;
}): boolean {
  const k = keys();
  if (!k) return false;
  const expected = createHmac("sha256", k.secret)
    .update(`${args.razorpayOrderId}|${args.razorpayPaymentId}`)
    .digest("hex");
  return safeEqualHex(expected, args.signature);
}

let warnedNoWebhookSecret = false;

/** Verifies a webhook payload against the raw request body. */
export function verifyWebhookSignature(rawBody: string, signature: string): boolean {
  const secret = process.env.RAZORPAY_WEBHOOK_SECRET;
  if (!secret) {
    if (!warnedNoWebhookSecret && process.env.RAZORPAY_KEY_ID) {
      warnedNoWebhookSecret = true;
      console.error(
        "[razorpay] RAZORPAY_WEBHOOK_SECRET is unset while live Razorpay keys are configured — ALL webhooks are rejected and paid orders will never reconcile. Set RAZORPAY_WEBHOOK_SECRET.",
      );
    }
    return false;
  }
  const expected = createHmac("sha256", secret).update(rawBody).digest("hex");
  return safeEqualHex(expected, signature);
}

export function publicKeyId(): string {
  return process.env.NEXT_PUBLIC_RAZORPAY_KEY_ID || process.env.RAZORPAY_KEY_ID || "";
}

/** Fetches a captured payment from Razorpay to reconcile amount/currency
 *  against the order we created (the checkout signature does NOT cover the
 *  amount). Returns null if keys are absent or the fetch fails. */
export async function fetchRazorpayPayment(
  paymentId: string,
): Promise<{ amount: number; currency: string; status: string; order_id: string | null } | null> {
  const k = keys();
  if (!k) return null;
  const auth = Buffer.from(`${k.id}:${k.secret}`).toString("base64");
  try {
    const res = await fetch(`${API}/payments/${encodeURIComponent(paymentId)}`, {
      headers: { Authorization: `Basic ${auth}` },
    });
    if (!res.ok) return null;
    const j = (await res.json()) as {
      amount?: number; currency?: string; status?: string; order_id?: string;
    };
    return {
      amount: Number(j.amount ?? 0),
      currency: String(j.currency ?? ""),
      status: String(j.status ?? ""),
      order_id: j.order_id ?? null,
    };
  } catch {
    return null;
  }
}

export type RazorpayOrderPayment = {
  id: string;
  amount: number;   // paise
  currency: string;
  status: string;   // created | authorized | captured | refunded | failed
  order_id: string | null;
};

/** Lists the payment attempts made against a Razorpay order — used by the
 *  reconciliation sweep to find money that was taken but never confirmed
 *  (callback lost and webhook missing). Returns null if keys are absent or
 *  the call fails, so the caller retries later rather than guessing. */
export async function fetchRazorpayOrderPayments(
  providerOrderId: string,
): Promise<RazorpayOrderPayment[] | null> {
  const k = keys();
  if (!k) return null;
  const auth = Buffer.from(`${k.id}:${k.secret}`).toString("base64");
  try {
    const res = await fetch(`${API}/orders/${encodeURIComponent(providerOrderId)}/payments`, {
      headers: { Authorization: `Basic ${auth}` },
      signal: AbortSignal.timeout(15_000),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { items?: Array<Partial<RazorpayOrderPayment>> };
    return (j.items ?? []).map((p) => ({
      id: String(p.id ?? ""),
      amount: Number(p.amount ?? 0),
      currency: String(p.currency ?? ""),
      status: String(p.status ?? ""),
      order_id: p.order_id ?? null,
    }));
  } catch {
    return null;
  }
}

/** Captures an `authorized` payment. Needed when the account's auto-capture
 *  setting is off — an authorized-but-uncaptured payment is auto-refunded by
 *  Razorpay after a few days, so it must never be treated as paid. Returns the
 *  resulting status, or null if the call fails. */
export async function captureRazorpayPayment(
  paymentId: string,
  amountPaise: number,
): Promise<string | null> {
  const k = keys();
  if (!k) return null;
  const auth = Buffer.from(`${k.id}:${k.secret}`).toString("base64");
  try {
    const res = await fetch(`${API}/payments/${encodeURIComponent(paymentId)}/capture`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({ amount: Math.round(amountPaise), currency: "INR" }),
    });
    if (!res.ok) return null;
    const j = (await res.json()) as { status?: string };
    return String(j.status ?? "");
  } catch {
    return null;
  }
}

/** Issues a full refund for a captured payment. Returns the refund id, or an
 *  error if Razorpay rejects it (e.g. already fully refunded) or is unreachable. */
export async function refundRazorpayPayment(
  paymentId: string,
  notes: Record<string, string>,
): Promise<{ id: string } | { error: string }> {
  const k = keys();
  if (!k) return { error: "Razorpay not configured" };
  const auth = Buffer.from(`${k.id}:${k.secret}`).toString("base64");
  try {
    const res = await fetch(`${API}/payments/${encodeURIComponent(paymentId)}/refund`, {
      method: "POST",
      headers: { Authorization: `Basic ${auth}`, "Content-Type": "application/json" },
      body: JSON.stringify({ speed: "normal", notes }),
    });
    if (!res.ok) {
      const t = await res.text().catch(() => "");
      return { error: `Razorpay refund failed (${res.status}): ${t.slice(0, 200)}` };
    }
    const j = (await res.json()) as { id: string };
    return { id: j.id };
  } catch (err) {
    return { error: (err as Error).message };
  }
}

/** payments.amount is stored in rupees; gateway amounts are in paise. */
export function amountMatches(storedRupees: number, gatewayPaise: number): boolean {
  return Math.round(storedRupees * 100) === Math.round(gatewayPaise);
}
