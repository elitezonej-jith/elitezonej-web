/**
 * In-process scheduler for the email outbox (single-server deployment).
 * Started once from instrumentation.ts. Runs every 30 s, never overlaps
 * itself, never keeps the process alive, and survives errors.
 * Disable with EMAIL_OUTBOX_INTERVAL_SEC=0 (e.g. when an external cron calls
 * /api/cron/email-outbox instead).
 */
declare global {
  // eslint-disable-next-line no-var
  var __ezj_outbox_timer: ReturnType<typeof setInterval> | undefined;
}

export function startEmailOutboxScheduler(): void {
  const sec = Number(process.env.EMAIL_OUTBOX_INTERVAL_SEC ?? 30);
  if (!Number.isFinite(sec) || sec <= 0 || globalThis.__ezj_outbox_timer) return;

  let running = false;
  const tick = async () => {
    if (running) return;
    running = true;
    try {
      const { processEmailOutbox } = await import("./outbox");
      const r = await processEmailOutbox();
      if (r.sent || r.failed) console.log(`[email-outbox] sent=${r.sent} failed=${r.failed}`);
    } catch (err) {
      console.error("[email-outbox] run failed:", (err as Error).message);
    } finally {
      running = false;
    }
  };
  globalThis.__ezj_outbox_timer = setInterval(tick, sec * 1000);
  globalThis.__ezj_outbox_timer.unref?.();
  setTimeout(tick, 5_000).unref?.();
}
