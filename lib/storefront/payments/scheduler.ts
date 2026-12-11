/**
 * In-process scheduler for the payment reconciliation sweep (single-server
 * deployment). Started once from instrumentation.ts. Runs every 5 minutes,
 * never overlaps itself, never keeps the process alive, survives errors.
 * Disable with PAYMENT_RECONCILE_INTERVAL_SEC=0 (e.g. when an external cron
 * calls /api/cron/reconcile-payments instead).
 */
declare global {
  // eslint-disable-next-line no-var
  var __ezj_reconcile_timer: ReturnType<typeof setInterval> | undefined;
}

export function startPaymentReconcileScheduler(): void {
  const sec = Number(process.env.PAYMENT_RECONCILE_INTERVAL_SEC ?? 300);
  if (!Number.isFinite(sec) || sec <= 0 || globalThis.__ezj_reconcile_timer) return;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { reconcilePayments } = await import("./reconcile");
      const r = await reconcilePayments();
      if (r.settled || r.mismatches || r.expired || r.attention || r.errors) {
        console.log(
          `[payments-reconcile] checked=${r.checked} settled=${r.settled} mismatches=${r.mismatches} ` +
            `expired=${r.expired} attention=${r.attention} errors=${r.errors}`,
        );
      }
    } catch (err) {
      console.error("[payments-reconcile] run failed:", (err as Error).message);
    } finally {
      running = false;
    }
  };
  globalThis.__ezj_reconcile_timer = setInterval(tick, sec * 1000);
  globalThis.__ezj_reconcile_timer.unref?.();
  setTimeout(tick, 20_000).unref?.();
}
