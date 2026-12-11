// Runs once when a Next.js server instance starts (see
// node_modules/next/dist/docs/app/api-reference/file-conventions/instrumentation.md).
export async function register(): Promise<void> {
  if (process.env.NEXT_RUNTIME !== "nodejs") return;
  // `next build` also loads this file in its prerender workers.
  if (process.env.NEXT_PHASE === "phase-production-build") return;

  // Production fail-fast: refuse to start with configuration that would
  // silently lose money or data, instead of discovering it on the first order.
  if (process.env.NODE_ENV === "production") {
    const { checkProductionEnv } = await import("./lib/env-check");
    const { errors, warnings } = checkProductionEnv(process.env);
    for (const w of warnings) console.warn(`[env] ${w}`);
    if (errors.length) {
      for (const e of errors) console.error(`[env] ${e}`);
      throw new Error(
        `Refusing to start: ${errors.length} required setting(s) missing or invalid. See .env.example.`,
      );
    }
  }

  // Order emails (transactional outbox) — sends queued confirmation /
  // shipping / owner-alert emails with retries.
  const { startEmailOutboxScheduler } = await import("./lib/email/scheduler");
  startEmailOutboxScheduler();

  // Payment reconciliation — asks Razorpay about unsettled orders and
  // settles money that was taken but never confirmed.
  const { startPaymentReconcileScheduler } = await import("./lib/storefront/payments/scheduler");
  startPaymentReconcileScheduler();
}
