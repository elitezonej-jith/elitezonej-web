/**
 * Production configuration check, used by `instrumentation.ts` at server
 * start. Errors stop the server; warnings only log (the feature they power
 * degrades gracefully). Pure function so it is easy to reason about.
 */
type Env = Record<string, string | undefined>;

export function checkProductionEnv(env: Env): { errors: string[]; warnings: string[] } {
  const errors: string[] = [];
  const warnings: string[] = [];
  const has = (k: string) => Boolean(env[k]?.trim());

  if (!has("DATABASE_URL")) {
    errors.push("DATABASE_URL is not set (PostgreSQL is required).");
  } else if (!/^postgres(ql)?:\/\//.test(env.DATABASE_URL!)) {
    errors.push("DATABASE_URL must be a postgres:// or postgresql:// URL.");
  }

  // Without a stable secret, checkout / receipt tokens use a per-process
  // random secret: links break on every restart and across instances.
  if ((env.CHECKOUT_TOKEN_SECRET ?? "").length < 16) {
    errors.push("CHECKOUT_TOKEN_SECRET must be set to a stable value of at least 16 characters.");
  }

  const razorpay = ["RAZORPAY_KEY_ID", "RAZORPAY_KEY_SECRET", "RAZORPAY_WEBHOOK_SECRET"];
  const set = razorpay.filter(has);
  if (set.length > 0 && set.length < razorpay.length) {
    errors.push(
      `Razorpay is partially configured — set all of ${razorpay.join(", ")} (missing: ${razorpay
        .filter((k) => !has(k))
        .join(", ")}).`,
    );
  }
  // NEXT_PUBLIC_* is inlined at build time and may be absent from the runtime
  // env (e.g. passed only as a Docker build-arg); compare only when present.
  if (
    has("RAZORPAY_KEY_ID") &&
    has("NEXT_PUBLIC_RAZORPAY_KEY_ID") &&
    env.NEXT_PUBLIC_RAZORPAY_KEY_ID !== env.RAZORPAY_KEY_ID
  ) {
    errors.push("NEXT_PUBLIC_RAZORPAY_KEY_ID must equal RAZORPAY_KEY_ID.");
  }
  if (set.length === 0) {
    // Without keys the store would fall back to the simulated payment —
    // which marks orders paid with no money. Refuse, unless explicitly a
    // sandbox (CI's Lighthouse run, a local `next start`).
    if (env.ALLOW_SANDBOX_PAYMENTS === "1") {
      warnings.push("Razorpay keys are not set — ALLOW_SANDBOX_PAYMENTS=1, checkout uses the simulated payment. Never do this on the live site.");
    } else {
      errors.push(
        "Razorpay keys are not set (RAZORPAY_KEY_ID, RAZORPAY_KEY_SECRET, RAZORPAY_WEBHOOK_SECRET). " +
          "Set them, or ALLOW_SANDBOX_PAYMENTS=1 for a non-live sandbox.",
      );
    }
  } else if (env.ALLOW_SANDBOX_PAYMENTS === "1") {
    warnings.push("ALLOW_SANDBOX_PAYMENTS=1 has no effect while Razorpay keys are set — remove it.");
  }

  if (!has("RESEND_API_KEY")) warnings.push("RESEND_API_KEY is not set — emails (OTP codes) cannot be sent.");
  if (has("RESEND_API_KEY") && !has("EMAIL_FROM")) {
    warnings.push("EMAIL_FROM is not set — emails go out from Resend's shared test sender.");
  }
  if (!has("FIREBASE_PROJECT_ID") || !has("FIREBASE_CLIENT_EMAIL") || !has("FIREBASE_PRIVATE_KEY")) {
    warnings.push("Firebase Admin credentials are incomplete — phone verification and Google sign-in are unavailable.");
  }
  if (!has("NEXT_PUBLIC_SITE_URL")) warnings.push("NEXT_PUBLIC_SITE_URL is not set.");
  if (env.ALLOW_STUDIO_SETUP === "1") {
    warnings.push("ALLOW_STUDIO_SETUP=1 — the /studio/setup page is open while no users exist. Unset it after first login.");
  }

  return { errors, warnings };
}
