"use client";
import { useActionState, useEffect, useState } from "react";
import Banner from "@/components/Banner";
import SubmitButton from "@/components/SubmitButton";
import RecoveryCodeReveal from "@/components/RecoveryCodeReveal";
import { LEAD_MIN_LENGTH, passcodeStrength } from "@/lib/passcode-rules";
import type { RecoverResult } from "../actions";

/** The lead EA's recovery code and a new passcode. On success, the NEW recovery code is shown once. */
export default function ForgotForm({ action }: { action: (prev: RecoverResult | null, fd: FormData) => Promise<RecoverResult> }) {
  const [state, formAction] = useActionState<RecoverResult | null, FormData>(action, null);
  const [standalone, setStandalone] = useState("0");
  const [strength, setStrength] = useState("");
  const [show, setShow] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches || (navigator as unknown as { standalone?: boolean }).standalone === true;
    setStandalone(isStandalone ? "1" : "0");
  }, []);

  if (state?.ok) {
    return (
      <div className="stack">
        <Banner icon="circleCheck" tone="ok" role="status">
          Your new passcode is set, and you are signed in. Every other device you were signed in on was signed out.
        </Banner>
        <p className="hint">Your old recovery code no longer works. This is your new one:</p>
        <RecoveryCodeReveal code={state.code} onDone={() => window.location.assign("/ea")} doneLabel="Go to Today" />
      </div>
    );
  }

  return (
    <form action={formAction} className="stack">
      <input type="hidden" name="standalone" value={standalone} />
      <p className="hint">For the lead EA. Enter the recovery code you saved when you set up your account (or made in Manage access), then choose a new passcode.</p>
      {state && !state.ok && (
        <Banner icon="alert" tone="warn" role="alert" testId="forgot-error">
          {state.message}
        </Banner>
      )}
      <label htmlFor="rc" className="field-label">Recovery code</label>
      <input id="rc" name="code" autoComplete="off" autoCapitalize="characters" autoCorrect="off" spellCheck={false} required placeholder="XXXXX-XXXXX-XXXXX-XXXXX" />
      <label htmlFor="np" className="field-label">New passcode</label>
      <div className="pass-row">
        <input
          id="np"
          name="next"
          type={show ? "text" : "password"}
          autoComplete="new-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          minLength={LEAD_MIN_LENGTH}
          onChange={(e) => setStrength(passcodeStrength(e.target.value).label)}
          aria-describedby="np-strength"
        />
        <button type="button" className="btn ghost" onClick={() => setShow(!show)}>
          {show ? "Hide" : "Show"}
        </button>
      </div>
      <p className="hint" id="np-strength" aria-live="polite">
        {strength || `At least ${LEAD_MIN_LENGTH} characters. A few unrelated words work well.`}
      </p>
      <label htmlFor="cp" className="field-label">New passcode again</label>
      <input id="cp" name="confirm" type={show ? "text" : "password"} autoComplete="new-password" autoCapitalize="none" autoCorrect="off" spellCheck={false} required />
      <SubmitButton className="btn wide big" pendingText="Checking…">Set new passcode</SubmitButton>
    </form>
  );
}
