"use client";
import { useActionState } from "react";
import { resetUserPasswordAction, type ActionState } from "../actions/team";

export default function ResetPasswordForm({ id, name }: { id: number; name: string }) {
  const [state, action, pending] = useActionState(resetUserPasswordAction, {} as ActionState);
  return (
    <form action={action} style={{ display: "flex", gap: 6, alignItems: "center" }}>
      <input type="hidden" name="id" value={id} />
      <input name="password" type="text" minLength={8} required className="stu-input"
             style={{ width: 150, padding: "6px 10px" }} placeholder="New password"
             aria-label={`New password for ${name}`} />
      <button className="stu-btn stu-btn--ghost stu-btn--sm" disabled={pending}>Reset</button>
      {state.ok && <span className="stu-form__ok" role="status">Reset</span>}
      {state.error && <span className="stu-form__error" role="alert">{state.error}</span>}
    </form>
  );
}
