"use client";
import { startTransition, useActionState, useEffect, useState } from "react";
import { signInWithGoogleAction, type GoogleAuthState } from "../../login/google-actions";

const initial: GoogleAuthState = {};

// Inlined at build time. Without client config the button would only ever
// fail, so it is not rendered at all.
const CONFIGURED = Boolean(
  process.env.NEXT_PUBLIC_FIREBASE_API_KEY && process.env.NEXT_PUBLIC_FIREBASE_AUTH_DOMAIN,
);
const REDIRECT_FLAG = "ezj_google_redirect"; // mirrors GOOGLE_REDIRECT_FLAG in lib/firebase/google-client.ts

/**
 * "Continue with Google". Firebase Auth is loaded only on click (dynamic
 * import), so it adds nothing to the page's initial bundle. The browser gets
 * a Firebase ID token and hands ONLY that token to the server action, which
 * verifies it and starts the customer session.
 */
export default function GoogleSignInButton({
  next,
  label = "Continue with Google",
}: {
  next?: string;
  label?: string;
}) {
  const [state, dispatch, pending] = useActionState(signInWithGoogleAction, initial);
  const [busy, setBusy] = useState(false);
  const [clientError, setClientError] = useState<string | null>(null);
  // The server error currently on screen belongs to this state object; a new
  // attempt hides it until the action answers again.
  const [hiddenState, setHiddenState] = useState<GoogleAuthState | null>(null);

  function submitToken(idToken: string) {
    const fd = new FormData();
    fd.set("idToken", idToken);
    if (next) fd.set("next", next);
    startTransition(() => {
      setBusy(false);
      dispatch(fd);
    });
  }

  // Finish a redirect-based sign-in (used only when the popup was blocked).
  // Firebase is loaded here only if this tab actually started a redirect.
  useEffect(() => {
    if (!CONFIGURED) return;
    let flagged = false;
    try {
      flagged = sessionStorage.getItem(REDIRECT_FLAG) === "1";
    } catch {}
    if (!flagged) return;
    let cancelled = false;
    setBusy(true);
    (async () => {
      const g = await import("../../../lib/firebase/google-client");
      try {
        const idToken = await g.completeGoogleRedirect();
        if (cancelled) return;
        if (idToken) submitToken(idToken);
        else setBusy(false);
      } catch (err) {
        if (cancelled) return;
        setClientError(g.googleErrorMessage(err));
        setBusy(false);
      }
    })().catch(() => {
      if (!cancelled) {
        setClientError("Google sign-in failed. Please try again.");
        setBusy(false);
      }
    });
    return () => {
      cancelled = true;
    };
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, []);

  if (!CONFIGURED) return null;

  async function onClick() {
    if (busy || pending) return;
    setClientError(null);
    setHiddenState(state);
    setBusy(true);
    let g: typeof import("../../../lib/firebase/google-client");
    try {
      g = await import("../../../lib/firebase/google-client");
    } catch {
      setClientError("Couldn't load Google sign-in. Check your connection and try again.");
      setBusy(false);
      return;
    }
    try {
      const res = await g.signInWithGoogle();
      if (res.kind === "token") submitToken(res.idToken);
      else if (res.kind === "cancelled") setBusy(false);
      // "redirecting": the page is navigating away — keep the busy state.
    } catch (err) {
      setClientError(g.googleErrorMessage(err));
      setBusy(false);
    }
  }

  const working = busy || pending;
  const error = working ? null : clientError ?? (state !== hiddenState ? state.error : undefined);

  return (
    <div className="auth-google">
      <button
        type="button"
        className="btn btn-lg btn-block auth-google-btn"
        onClick={onClick}
        disabled={working}
        aria-busy={working}
        aria-describedby={error ? "auth-google-err" : undefined}
      >
        {working ? (
          <span className="auth-google-spinner" aria-hidden="true" />
        ) : (
          <GoogleMark />
        )}
        <span>{working ? "Signing in with Google…" : label}</span>
      </button>
      {error && (
        <p id="auth-google-err" className="auth-err" role="alert">
          {error}
        </p>
      )}
      <p className="auth-divider" role="separator" aria-label="or">
        <span aria-hidden="true">or</span>
      </p>
    </div>
  );
}

/** Google "G" logo (brand colours are fixed by Google's guidelines). */
function GoogleMark() {
  return (
    <svg className="auth-google-mark" viewBox="0 0 48 48" width="20" height="20" aria-hidden="true" focusable="false">
      <path fill="#EA4335" d="M24 9.5c3.54 0 6.71 1.22 9.21 3.6l6.85-6.85C35.9 2.38 30.47 0 24 0 14.62 0 6.51 5.38 2.56 13.22l7.98 6.19C12.43 13.72 17.74 9.5 24 9.5z" />
      <path fill="#4285F4" d="M46.98 24.55c0-1.57-.15-3.09-.38-4.55H24v9.02h12.94c-.58 2.96-2.26 5.48-4.78 7.18l7.73 6c4.51-4.18 7.09-10.36 7.09-17.65z" />
      <path fill="#FBBC05" d="M10.53 28.59c-.48-1.45-.76-2.99-.76-4.59s.27-3.14.76-4.59l-7.98-6.19C.92 16.46 0 20.12 0 24c0 3.88.92 7.54 2.56 10.78l7.97-6.19z" />
      <path fill="#34A853" d="M24 48c6.48 0 11.93-2.13 15.89-5.81l-7.73-6c-2.15 1.45-4.92 2.3-8.16 2.3-6.26 0-11.57-4.22-13.47-9.91l-7.98 6.19C6.51 42.62 14.62 48 24 48z" />
    </svg>
  );
}
