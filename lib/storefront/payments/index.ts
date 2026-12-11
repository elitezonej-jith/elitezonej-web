import "server-only";
import {
  razorpayConfigured,
  createRazorpayOrder,
  publicKeyId,
} from "./razorpay";
import { isDurablePersistence } from "../../admin/db";

export type ProviderName = "razorpay" | "offline";

/**
 * Razorpay when fully configured, otherwise an `offline` mode that still
 * persists orders (as pending) so dev/preview environments and a no-keys
 * launch keep working with manual confirmation.
 */
export function activeProvider(): ProviderName {
  return razorpayConfigured() ? "razorpay" : "offline";
}

/** The no-keys sandbox (offline orders + simulated payment) is for
 *  development. In production it is refused unless ALLOW_SANDBOX_PAYMENTS=1
 *  (CI's Lighthouse run, a local `next start`). */
export function sandboxPaymentsAllowed(): boolean {
  return process.env.NODE_ENV !== "production" || process.env.ALLOW_SANDBOX_PAYMENTS === "1";
}

export type CreatedProviderOrder = {
  provider: ProviderName;
  providerOrderId: string | null;
  publicKey?: string;
};

export async function createProviderOrder(args: {
  amount: number;
  receipt: string;
}): Promise<CreatedProviderOrder> {
  if (activeProvider() === "razorpay") {
    // Gate (RF-7): only take a real payment when the Postgres database
    // is confirmed reachable. Fail-closed — any probe failure keeps live
    // payments disabled rather than risk money the system can't durably
    // record.
    if (!(await isDurablePersistence())) {
      throw new Error(
        "Live payments are disabled: a durable database is not confirmed. " +
          "Set a reachable DATABASE_URL and run the migrations before accepting real payments.",
      );
    }
    const o = await createRazorpayOrder(args);
    return { provider: "razorpay", providerOrderId: o.id, publicKey: publicKeyId() };
  }
  if (!sandboxPaymentsAllowed()) {
    throw new Error("Online payments are not configured (Razorpay keys missing in production).");
  }
  return { provider: "offline", providerOrderId: null };
}

export { verifyCheckoutSignature, verifyWebhookSignature } from "./razorpay";
