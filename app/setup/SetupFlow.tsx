"use client";
import { useActionState, useEffect, useRef, useState, startTransition } from "react";
import Banner from "@/components/Banner";
import SubmitButton from "@/components/SubmitButton";
import RecoveryCodeReveal from "@/components/RecoveryCodeReveal";
import { LEAD_MIN_LENGTH, leadPasscodeProblem, passcodeStrength } from "@/lib/passcode-rules";
import { checkSetupKey, finishSetup, type SetupResult } from "./actions";

type Address = "Sir" | "Ma" | "name";
const STEPS = ["Setup key", "Your organisation", "Your account", "Recovery code"] as const;

/**
 * The setup screen, one step at a time: 1 the setup key (nothing else is shown before it is accepted),
 * 2 the organisation and how to address the MD, 3 the lead EA's name and passcode, 4 the recovery code (shown once).
 * Nothing is saved until the last step, which sends everything again and the server checks it all again.
 */
export default function SetupFlow({ appName }: { appName: string }) {
  const [step, setStep] = useState<1 | 2 | 3 | 4>(1);
  const [key, setKey] = useState("");
  const [recovery, setRecovery] = useState("");
  const [orgName, setOrgName] = useState("");
  const [address, setAddress] = useState<Address>("Sir");
  const [mdName, setMdName] = useState("");
  const [leadName, setLeadName] = useState("");
  const [passcode, setPasscode] = useState("");
  const [confirm, setConfirm] = useState("");
  const [show, setShow] = useState(false);
  const [localError, setLocalError] = useState<string | null>(null);

  const [keyState, keyAction] = useActionState<SetupResult | null, FormData>(checkSetupKey, null);
  const [finishState, finishAction, finishing] = useActionState<SetupResult | null, FormData>(finishSetup, null);
  const heading = useRef<HTMLHeadingElement>(null);

  // Step 1 accepted: keep the key in memory (sent again at the end) and the recovery code made for step 4.
  useEffect(() => {
    if (keyState?.ok) {
      setRecovery(keyState.recoveryCode);
      setStep(2);
    }
  }, [keyState]);
  // The server refused the last step: go back to the step it names.
  useEffect(() => {
    if (finishState && !finishState.ok) setStep(finishState.step);
  }, [finishState]);
  useEffect(() => {
    setLocalError(null);
    heading.current?.focus();
  }, [step]);

  const serverError = finishState && !finishState.ok && finishState.step === step ? finishState.message : null;
  const keyError = step === 1 && keyState && !keyState.ok ? keyState.message : null;
  const error = localError ?? serverError ?? keyError;
  const strength = passcodeStrength(passcode);

  function finish() {
    const fd = new FormData();
    fd.set("key", key);
    fd.set("org_name", orgName);
    fd.set("md_address", address);
    fd.set("md_name", mdName);
    fd.set("lead_name", leadName);
    fd.set("passcode", passcode);
    fd.set("confirm", confirm);
    fd.set("recovery_code", recovery);
    fd.set("saved", "on");
    startTransition(() => finishAction(fd));
  }

  return (
    <div className="stack setup">
      <p className="hint" aria-live="polite">
        Step {step} of {STEPS.length}: {STEPS[step - 1]}
      </p>
      <h2 className="setup-title" tabIndex={-1} ref={heading}>
        {step === 1 ? "Enter the setup key" : step === 2 ? "Your organisation" : step === 3 ? "Your account (lead EA)" : "Save your recovery code"}
      </h2>
      {error && (
        <Banner icon="alert" tone="warn" role="alert" testId="setup-error">
          {error}
        </Banner>
      )}

      {step === 1 && (
        <form action={keyAction} className="stack">
          <p className="hint">
            The setup key is the SETUP_TOKEN value in this site&apos;s hosting settings. Only the person who runs the hosting
            has it, so nobody else can set this site up.
          </p>
          <label htmlFor="setup-key" className="field-label">Setup key</label>
          <input
            id="setup-key"
            name="key"
            type="password"
            autoComplete="off"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
            value={key}
            onChange={(e) => setKey(e.target.value)}
          />
          <SubmitButton className="btn wide big" pendingText="Checking…">Continue</SubmitButton>
        </form>
      )}

      {step === 2 && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (address === "name" && mdName.trim().length < 2) return setLocalError("Please type how to address the MD, e.g. “Dr Bello”.");
            setStep(3);
          }}
        >
          <label htmlFor="org-name" className="field-label">Organisation name (optional)</label>
          <input id="org-name" value={orgName} onChange={(e) => setOrgName(e.target.value)} maxLength={60} placeholder="e.g. Northwind Foods" autoComplete="organization" />
          <p className="hint">Shown on the sign-in screen and in the calendar name, e.g. “{orgName.trim() || "Northwind Foods"} · {appName}”.</p>
          <span className="field-label" id="address-label">How should the app address the MD?</span>
          <div className="segmented compact" role="radiogroup" aria-labelledby="address-label">
            {(
              [
                ["Sir", "Sir"],
                ["Ma", "Ma"],
                ["name", "By name"],
              ] as const
            ).map(([k, label]) => (
              <button key={k} type="button" role="radio" aria-checked={address === k} className={address === k ? "active" : ""} onClick={() => setAddress(k)}>
                {label}
              </button>
            ))}
          </div>
          {address === "name" && (
            <>
              <label htmlFor="md-name" className="field-label">The MD&apos;s name, as you&apos;d greet them</label>
              <input id="md-name" value={mdName} onChange={(e) => setMdName(e.target.value)} maxLength={40} placeholder="e.g. Dr Bello" autoComplete="off" />
            </>
          )}
          <p className="hint">
            For example: “Good morning, {address === "name" ? mdName.trim() || "Dr Bello" : address}”.
          </p>
          <div className="row">
            <button type="button" className="btn ghost" onClick={() => setStep(1)}>Back</button>
            <button type="submit" className="btn grow">Next</button>
          </div>
        </form>
      )}

      {step === 3 && (
        <form
          className="stack"
          onSubmit={(e) => {
            e.preventDefault();
            if (leadName.trim().length < 2) return setLocalError("Please type your name.");
            const problem = leadPasscodeProblem(passcode, confirm, [orgName, leadName, address === "name" ? mdName : null, appName]);
            if (problem) return setLocalError(problem);
            setStep(4);
          }}
        >
          <p className="hint">You are the lead EA: you send the plan to the MD and manage who has access.</p>
          <label htmlFor="lead-name" className="field-label">Your name</label>
          <input id="lead-name" value={leadName} onChange={(e) => setLeadName(e.target.value)} maxLength={60} placeholder="e.g. A. Bello" autoComplete="name" required />
          <label htmlFor="new-pass" className="field-label">Your passcode</label>
          <div className="pass-row">
            <input
              id="new-pass"
              type={show ? "text" : "password"}
              value={passcode}
              onChange={(e) => setPasscode(e.target.value)}
              autoComplete="new-password"
              autoCapitalize="none"
              autoCorrect="off"
              spellCheck={false}
              minLength={LEAD_MIN_LENGTH}
              required
              aria-describedby="pass-strength"
            />
            <button type="button" className="btn ghost" onClick={() => setShow(!show)}>
              {show ? "Hide" : "Show"}
            </button>
          </div>
          <div className={`strength level-${strength.level}`} aria-hidden="true">
            <span />
          </div>
          <p className="hint" id="pass-strength" aria-live="polite">
            {strength.label || `At least ${LEAD_MIN_LENGTH} characters. A few unrelated words work well, e.g. “mango river lantern”.`}
          </p>
          <label htmlFor="confirm-pass" className="field-label">Your passcode again</label>
          <input
            id="confirm-pass"
            type={show ? "text" : "password"}
            value={confirm}
            onChange={(e) => setConfirm(e.target.value)}
            autoComplete="new-password"
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            required
          />
          <p className="hint">Passcodes are not case-sensitive, and spaces count the same as hyphens.</p>
          <div className="row">
            <button type="button" className="btn ghost" onClick={() => setStep(2)}>Back</button>
            <button type="submit" className="btn grow">Next</button>
          </div>
        </form>
      )}

      {step === 4 && (
        <>
          <RecoveryCodeReveal code={recovery} onDone={finish} doneLabel="Finish setup" busy={finishing} />
          <button type="button" className="btn quiet" onClick={() => setStep(3)} disabled={finishing}>
            Back
          </button>
        </>
      )}
    </div>
  );
}
