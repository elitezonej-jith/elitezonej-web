"use server";
import { ipFromHeaders } from "@/lib/client-ip";
import { cookies, headers } from "next/headers";
import { redirect } from "next/navigation";
import { z } from "zod";
import { rateLimit } from "../../lib/admin/rate-limit";
import {
  CUSTOMER_SESSION_COOKIE,
  CUSTOMER_COOKIE_OPTIONS,
  startSession,
  safeNextPath,
} from "../../lib/storefront/auth";
import { verifyGoogleSignInToken } from "../../lib/firebase/admin";
import { signInOrCreateGoogleCustomer } from "../../lib/admin/repos/customer-google";
import { logAudit } from "../../lib/admin/repos/audit";

export type GoogleAuthState = { error?: string };

// A Firebase ID token is a ~1–1.5 KB JWT; the bounds just reject junk early.
const GoogleSignInSchema = z.object({
  idToken: z.string().min(100).max(4096),
  next: z.string().max(2048).optional(),
});

/**
 * "Continue with Google". The browser only sends the Firebase ID token; the
 * email, name and Google id are read from the token after firebase-admin has
 * verified it — nothing identity-related from the client is trusted. This is
 * a public (unauthenticated) action by design: it is the sign-in itself.
 */
export async function signInWithGoogleAction(
  _prev: GoogleAuthState,
  fd: FormData,
): Promise<GoogleAuthState> {
  const h = await headers();
  const ip = ipFromHeaders(h);
  const ua = h.get("user-agent") || null;

  const rl = rateLimit(`cust-google:${ip}`, 20, 15 * 60 * 1000);
  if (!rl.ok) {
    return { error: `Too many attempts. Try again in ${Math.ceil(rl.retryAfterSec / 60)} min.` };
  }

  const parsed = GoogleSignInSchema.safeParse({
    idToken: fd.get("idToken") ?? "",
    next: fd.get("next") ?? undefined,
  });
  if (!parsed.success) return { error: "Google sign-in failed. Please try again." };

  const verified = await verifyGoogleSignInToken(parsed.data.idToken);
  if (!verified.ok) {
    switch (verified.reason) {
      case "UNCONFIGURED":
        return { error: "Google sign-in is unavailable right now. Please use email instead." };
      case "STALE":
        return { error: "That Google sign-in has expired. Please try again." };
      case "UNVERIFIED_EMAIL":
        return { error: "Your Google account's email isn't verified. Please use email sign-in instead." };
      default:
        return { error: "Google sign-in failed. Please try again." };
    }
  }

  const { firstName, lastName } = splitName(verified.user.name);
  const result = await signInOrCreateGoogleCustomer({
    googleUid: verified.user.googleUid,
    email: verified.user.email,
    firstName,
    lastName,
  });
  if (!result.ok) {
    return {
      error:
        "This email is already linked to a different Google account. Sign in with that Google account or use an email code.",
    };
  }

  const sess = await startSession(result.customerId, ip, ua);
  const c = await cookies();
  c.set(CUSTOMER_SESSION_COOKIE, sess.id, {
    ...CUSTOMER_COOKIE_OPTIONS,
    expires: new Date(sess.expires_at),
  });
  await logAudit({
    user_id: null,
    action: result.outcome === "created" ? "customer_google_signup" : "customer_google_signin",
    entity: "customer",
    entity_id: String(result.customerId),
    payload: { outcome: result.outcome },
  });

  // redirect() throws — must stay outside any try/catch.
  redirect(safeNextPath(parsed.data.next));
}

/** "Ada King Lovelace" → { first: "Ada", last: "King Lovelace" }, capped to the
 *  same 60-char limits the signup form enforces. */
function splitName(full: string): { firstName: string; lastName: string } {
  const parts = full.replace(/[\x00-\x1f]/g, "").trim().split(/\s+/).filter(Boolean);
  const firstName = (parts[0] ?? "").slice(0, 60);
  const lastName = parts.slice(1).join(" ").slice(0, 60);
  return { firstName, lastName };
}
