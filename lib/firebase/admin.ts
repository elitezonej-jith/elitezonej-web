import "server-only";
import { initializeApp, getApps, cert, type App } from "firebase-admin/app";
import { getAuth, type Auth } from "firebase-admin/auth";

/**
 * Firebase Admin SDK — used server-side to verify ID tokens from phone auth
 * and Google sign-in.
 *
 * Credentials come from environment variables:
 *   FIREBASE_PROJECT_ID
 *   FIREBASE_CLIENT_EMAIL
 *   FIREBASE_PRIVATE_KEY (base64 encoded or raw with \n)
 *
 * If no credentials are set, admin falls back to application default credentials
 * (works in GCP environments) or is unavailable (token verification will fail gracefully).
 */

let adminApp: App | null = null;
let adminAuth: Auth | null = null;

function getAdminApp(): App | null {
  if (adminApp) return adminApp;
  if (getApps().length > 0) {
    adminApp = getApps()[0];
    return adminApp;
  }

  const projectId = process.env.FIREBASE_PROJECT_ID;
  const clientEmail = process.env.FIREBASE_CLIENT_EMAIL;
  const privateKeyRaw = process.env.FIREBASE_PRIVATE_KEY;

  if (!projectId || !clientEmail || !privateKeyRaw) {
    console.warn("[firebase-admin] Missing credentials — phone verification and Google sign-in will be unavailable.");
    return null;
  }

  // Handle both raw (with literal \n) and base64-encoded private keys
  const privateKey = privateKeyRaw.includes("-----BEGIN")
    ? privateKeyRaw.replace(/\\n/g, "\n")
    : Buffer.from(privateKeyRaw, "base64").toString("utf-8");

  adminApp = initializeApp({
    credential: cert({ projectId, clientEmail, privateKey }),
  });
  return adminApp;
}

export function getFirebaseAuth(): Auth | null {
  if (adminAuth) return adminAuth;
  const app = getAdminApp();
  if (!app) return null;
  adminAuth = getAuth(app);
  return adminAuth;
}

/**
 * Verify a Firebase ID token and extract the phone number.
 * Returns the verified phone number or null if verification fails.
 */
export async function verifyPhoneToken(idToken: string): Promise<string | null> {
  const auth = getFirebaseAuth();
  if (!auth) {
    console.warn("[firebase-admin] Auth not available — cannot verify phone token.");
    return null;
  }

  try {
    const decoded = await auth.verifyIdToken(idToken);
    return decoded.phone_number ?? null;
  } catch (error) {
    console.error("[firebase-admin] Token verification failed:", (error as Error).message);
    return null;
  }
}

/** Max age of the Google sign-in itself (token `auth_time`), limiting replay
 *  of a captured ID token to a short window after the user actually signed in. */
const GOOGLE_AUTH_MAX_AGE_SEC = 5 * 60;

export type VerifiedGoogleUser = {
  /** Google account subject id (stable per Google account). */
  googleUid: string;
  /** Google-verified email, lower-cased. */
  email: string;
  name: string;
};

export type GoogleTokenResult =
  | { ok: true; user: VerifiedGoogleUser }
  | { ok: false; reason: "UNCONFIGURED" | "INVALID" | "STALE" | "UNVERIFIED_EMAIL" };

/**
 * Verify a Firebase ID token produced by a Google sign-in. Every identity
 * field returned comes from the verified token — never from the client.
 * Checks: signature/audience/issuer/expiry (verifyIdToken), revocation and
 * disabled users (checkRevoked=true), provider is google.com, email present
 * and verified, and the sign-in happened within the last 5 minutes.
 */
export async function verifyGoogleSignInToken(idToken: string): Promise<GoogleTokenResult> {
  const auth = getFirebaseAuth();
  if (!auth) return { ok: false, reason: "UNCONFIGURED" };

  let decoded: Awaited<ReturnType<Auth["verifyIdToken"]>>;
  try {
    decoded = await auth.verifyIdToken(idToken, true);
  } catch (error) {
    console.warn("[firebase-admin] Google ID token rejected:", (error as { code?: string }).code ?? (error as Error).message);
    return { ok: false, reason: "INVALID" };
  }

  if (decoded.firebase?.sign_in_provider !== "google.com") return { ok: false, reason: "INVALID" };

  const nowSec = Math.floor(Date.now() / 1000);
  if (typeof decoded.auth_time !== "number" || nowSec - decoded.auth_time > GOOGLE_AUTH_MAX_AGE_SEC) {
    return { ok: false, reason: "STALE" };
  }

  if (decoded.email_verified !== true || typeof decoded.email !== "string" || !decoded.email) {
    return { ok: false, reason: "UNVERIFIED_EMAIL" };
  }

  // Prefer the Google account's own subject id; it survives the Firebase user
  // record being deleted and recreated.
  const googleIds = decoded.firebase.identities?.["google.com"];
  const googleUid = Array.isArray(googleIds) && typeof googleIds[0] === "string" ? googleIds[0] : null;
  if (!googleUid) return { ok: false, reason: "INVALID" };

  return {
    ok: true,
    user: {
      googleUid,
      email: decoded.email.trim().toLowerCase(),
      name: typeof decoded.name === "string" ? decoded.name : "",
    },
  };
}
