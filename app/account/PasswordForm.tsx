"use client";
import { useActionState, useCallback, useEffect, useState } from "react";
import Link from "next/link";
import { changePasswordAction, setPasswordAction, type PasswordState } from "./password-actions";
import type { PasswordMode } from "../../lib/storefront/session";

const initial: PasswordState = {};

/**
 * Account → Password. `mode` comes from the server (boolean-derived, never the
 * hash). After a first password is set the page revalidates and mode flips to
 * "change", which remounts the inner form — so the success notice lives here.
 */
export default function PasswordSection({ mode }: { mode: PasswordMode }) {
  const [notice, setNotice] = useState<string | null>(null);
  const [forceReauth, setForceReauth] = useState(false);
  const onReauth = useCallback(() => setForceReauth(true), []);
  const effective: PasswordMode = forceReauth && mode === "set" ? "reauth" : mode;

  return (
    <section className="acc-section acc-password" aria-labelledby="acc-password-title">
      <div className="acc-section__head">
        <h2 className="acc-section__title" id="acc-password-title">
          {effective === "change" ? "Change password" : "Set a password"}
        </h2>
      </div>

      <p className="acc-pw-ok" role="status" aria-live="polite">{notice ?? ""}</p>

      {effective === "change" && (
        <ChangePasswordForm onDone={setNotice} />
      )}
      {effective === "set" && (
        <SetPasswordForm
          onDone={setNotice}
          onReauth={onReauth}
        />
      )}
      {effective === "reauth" && (
        <p className="acc-pw-note">
          You signed in without a password. For your security, sign in again with an email
          code to set a password.{" "}
          <Link href="/login">Sign in again</Link>
        </p>
      )}
    </section>
  );
}

function SetPasswordForm({ onDone, onReauth }: {
  onDone: (msg: string | null) => void;
  onReauth: () => void;
}) {
  const [state, action, pending] = useActionState(setPasswordAction, initial);

  useEffect(() => {
    if (state.ok && state.message) onDone(state.message);
    else if (state.error) onDone(null);
    if (state.reauth) onReauth();
  }, [state, onDone, onReauth]);

  return (
    <form className="auth-form" action={action} noValidate>
      <p className="acc-pw-note">
        Add a password so you can also sign in with your email and password.
      </p>
      <div>
        <label htmlFor="pw-new">New password</label>
        <input
          id="pw-new"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={200}
          required
          aria-describedby="pw-rule"
        />
        <p className="acc-pw-hint" id="pw-rule">At least 8 characters.</p>
      </div>
      <div>
        <label htmlFor="pw-confirm">Confirm new password</label>
        <input
          id="pw-confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={200}
          required
        />
      </div>
      {state.error && <p className="auth-err" role="alert">{state.error}</p>}
      <button type="submit" className="btn btn-secondary btn-block" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : "Set password"}
      </button>
    </form>
  );
}

function ChangePasswordForm({ onDone }: { onDone: (msg: string | null) => void }) {
  const [state, action, pending] = useActionState(changePasswordAction, initial);

  useEffect(() => {
    if (state.ok && state.message) onDone(state.message);
    else if (state.error) onDone(null);
  }, [state, onDone]);

  return (
    <form className="auth-form" action={action} noValidate>
      <div>
        <label htmlFor="pw-current">Current password</label>
        <input
          id="pw-current"
          name="current"
          type="password"
          autoComplete="current-password"
          maxLength={200}
          required
        />
      </div>
      <div>
        <label htmlFor="pw-new">New password</label>
        <input
          id="pw-new"
          name="password"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={200}
          required
          aria-describedby="pw-rule"
        />
        <p className="acc-pw-hint" id="pw-rule">At least 8 characters, different from your current one.</p>
      </div>
      <div>
        <label htmlFor="pw-confirm">Confirm new password</label>
        <input
          id="pw-confirm"
          name="confirm"
          type="password"
          autoComplete="new-password"
          minLength={8}
          maxLength={200}
          required
        />
      </div>
      {state.error && <p className="auth-err" role="alert">{state.error}</p>}
      <button type="submit" className="btn btn-secondary btn-block" disabled={pending} aria-busy={pending}>
        {pending ? "Saving…" : "Change password"}
      </button>
    </form>
  );
}
