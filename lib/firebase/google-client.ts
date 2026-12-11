/**
 * Browser-only Google sign-in helpers. ONLY ever load this module with a
 * dynamic `import()` from an event handler (see
 * app/components/auth/GoogleSignInButton.tsx) — it pulls in firebase/app +
 * firebase/auth, which must stay out of the initial page bundle.
 *
 * The Firebase client session is discarded as soon as we hold the ID token:
 * the server verifies the token and issues our own customer session cookie,
 * which is the only session the storefront recognises.
 */
import {
  GoogleAuthProvider,
  getRedirectResult,
  signInWithPopup,
  signInWithRedirect,
  signOut,
  type UserCredential,
} from "firebase/auth";
import { auth } from "./client";

/** Set before a redirect sign-in so the page knows to finish it on return —
 *  without it we never load Firebase on page load. */
export const GOOGLE_REDIRECT_FLAG = "ezj_google_redirect";

export type GooglePopupResult =
  | { kind: "token"; idToken: string }
  | { kind: "redirecting" }
  | { kind: "cancelled" };

function provider(): GoogleAuthProvider {
  const p = new GoogleAuthProvider();
  // Always show the account chooser so shared devices don't silently reuse
  // whichever Google account is already signed in.
  p.setCustomParameters({ prompt: "select_account" });
  return p;
}

async function tokenAndDiscard(cred: UserCredential): Promise<string> {
  const idToken = await cred.user.getIdToken();
  await signOut(auth).catch(() => {});
  return idToken;
}

function errorCode(err: unknown): string {
  return typeof err === "object" && err !== null && "code" in err
    ? String((err as { code: unknown }).code)
    : "";
}

export async function signInWithGoogle(): Promise<GooglePopupResult> {
  try {
    const cred = await signInWithPopup(auth, provider());
    return { kind: "token", idToken: await tokenAndDiscard(cred) };
  } catch (err) {
    const code = errorCode(err);
    if (code === "auth/popup-closed-by-user" || code === "auth/cancelled-popup-request") {
      return { kind: "cancelled" };
    }
    if (code === "auth/popup-blocked" || code === "auth/operation-not-supported-in-this-environment") {
      sessionStorage.setItem(GOOGLE_REDIRECT_FLAG, "1");
      await signInWithRedirect(auth, provider());
      return { kind: "redirecting" };
    }
    throw err;
  }
}

/** Finish a redirect sign-in after the browser returns. Null if there was none. */
export async function completeGoogleRedirect(): Promise<string | null> {
  sessionStorage.removeItem(GOOGLE_REDIRECT_FLAG);
  const cred = await getRedirectResult(auth);
  return cred ? tokenAndDiscard(cred) : null;
}

/** Friendly message for a Firebase client error. */
export function googleErrorMessage(err: unknown): string {
  switch (errorCode(err)) {
    case "auth/network-request-failed":
      return "Network error — check your connection and try again.";
    case "auth/unauthorized-domain":
    case "auth/operation-not-allowed":
    case "auth/invalid-api-key":
    case "auth/configuration-not-found":
      return "Google sign-in isn't available right now. Please use email instead.";
    case "auth/account-exists-with-different-credential":
      return "This email is registered with a different sign-in method. Please use email sign-in.";
    case "auth/user-disabled":
      return "This account has been disabled.";
    default:
      return "Google sign-in failed. Please try again.";
  }
}
