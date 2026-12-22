"use client";
import { useActionState, useEffect, useState } from "react";
import SubmitButton from "@/components/SubmitButton";
import Icon from "@/components/Icon";
import { generateDigits, generateWords } from "@/lib/words";
import { changeEaPasscode, createRecoveryCode, setBossPasscode, setCoEaPasscode, type FormResult } from "./actions";
import { APP_NAME, MD_ADDRESS as DEFAULT_ADDRESS } from "@/lib/brand";
import { LEAD_MIN_LENGTH, passcodeStrength } from "@/lib/passcode-rules";
import RecoveryCodeReveal from "@/components/RecoveryCodeReveal";

function whatsappMessage(code: string, appUrl: string, who: { name?: string } | null, MD_ADDRESS: string) {
  if (who)
    return (
      `Good day, ${who.name}. I've set up your access to ${APP_NAME}, the app we now use for the MD's daily plan, follow-ups and decisions.\n\n` +
      `Open ${appUrl} on your phone and sign in with this passcode: ${code}\n\n` +
      `Your phone will remember you after that. Kindly delete this message once you've signed in. Thank you.`
    );
  return (
    `Good day, ${MD_ADDRESS}. Your ${APP_NAME} passcode is: ${code}\n\n` +
    `Open ${APP_NAME} (${appUrl}) from your home screen and enter it once. Your phone will remember it after that.\n\n` +
    `Kindly delete this message once you've signed in. Thank you, ${MD_ADDRESS}.`
  );
}

/** Set the MD's passcode, or (with `member`) the other EA's. */
export function BossPasscodeForm({
  hasStored,
  member,
  mdAddress = DEFAULT_ADDRESS,
  starterWorks = false,
}: {
  hasStored: boolean;
  member?: { id: string; name: string };
  /** How the app addresses the MD (for the WhatsApp message). */
  mdAddress?: string;
  /** An older site's BOSS_PASSCODE is set in the server settings (it works until a passcode is set here). */
  starterWorks?: boolean;
}) {
  const [state, action] = useActionState<FormResult | null, FormData>(member ? setCoEaPasscode : setBossPasscode, null);
  const [code, setCode] = useState("");
  const [saved, setSaved] = useState<string | null>(null);
  const [copied, setCopied] = useState(false);
  const [origin, setOrigin] = useState("");

  useEffect(() => setOrigin(window.location.origin), []);

  // When the save succeeds, show the passcode once (with Copy / WhatsApp) and clear the box.
  useEffect(() => {
    if (state?.ok && code) {
      setSaved(code);
      setCode("");
      setCopied(false);
    }
    // eslint-disable-next-line react-hooks/exhaustive-deps
  }, [state?.stamp]);

  async function copy() {
    if (!saved) return;
    try {
      await navigator.clipboard.writeText(saved);
      setCopied(true);
    } catch {
      window.prompt("Copy the passcode:", saved);
    }
  }

  return (
    <div className="stack">
      <p className="hint">
        {hasStored
          ? "Their passcode is set. You can change it here at any time (for example, if they forget it)."
          : member
            ? "No passcode yet, so they can't sign in. Set one below."
            : starterWorks
              ? "Their passcode hasn't been set here yet. Until you set one, the starting BOSS_PASSCODE from your hosting settings works."
              : "No passcode yet, so they can't sign in. Set one below and send it to them."}
      </p>

      {saved ? (
        <div className="reveal">
          <p className="hint">New passcode, shown only this once:</p>
          <p className="code">{saved}</p>
          <div className="row">
            <button className="btn ghost" type="button" onClick={copy}>
              <Icon name={copied ? "check" : "copy"} size="sm" />
              {copied ? "Copied" : "Copy"}
            </button>
            <a
              className="btn ghost"
              href={`https://wa.me/?text=${encodeURIComponent(whatsappMessage(saved, origin, member ?? null, mdAddress))}`}
              target="_blank"
              rel="noopener noreferrer"
            >
              <Icon name="whatsapp" size="sm" />
              Send via WhatsApp
            </a>
          </div>
          <p className="hint">{state?.message}</p>
          <button className="btn quiet small" type="button" onClick={() => setSaved(null)}>Done, hide it</button>
        </div>
      ) : (
        <form action={action} className="stack">
          {member && <input type="hidden" name="member_id" value={member.id} />}
          <label htmlFor={member ? "member-pass" : "boss-pass"}>New passcode for {member ? member.name : "the MD"}</label>
          <input
            id={member ? "member-pass" : "boss-pass"}
            name="passcode"
            value={code}
            onChange={(e) => setCode(e.target.value)}
            autoCapitalize="none"
            autoCorrect="off"
            spellCheck={false}
            autoComplete="off"
            placeholder="Type one, or generate below"
            required
          />
          <div className="row">
            <span className="hint">Generate one for me:</span>
            <button type="button" className="btn ghost small" onClick={() => setCode(generateWords(3))}>3 words</button>
            <button type="button" className="btn ghost small" onClick={() => setCode(generateDigits(6))}>6 digits</button>
          </div>
          <label className="check">
            <input type="checkbox" name="signout_devices" />
            Also sign out their devices (they will need the new passcode on each phone)
          </label>
          {state && !state.ok && (
            <p className="form-error" role="alert">
              <Icon name="alert" size="sm" />
              {state.message}
            </p>
          )}
          <SubmitButton className="btn wide">{member ? `Save ${member.name}'s passcode` : "Save the passcode"}</SubmitButton>
        </form>
      )}
    </div>
  );
}

export function EaPasscodeForm() {
  const [state, action] = useActionState<FormResult | null, FormData>(changeEaPasscode, null);
  const [formKey, setFormKey] = useState(0);
  const [strength, setStrength] = useState("");
  useEffect(() => {
    if (state?.ok) setFormKey((k) => k + 1); // clear the boxes after a successful change
  }, [state?.stamp, state?.ok]);

  return (
    <form key={formKey} action={action} className="stack">
      <label htmlFor="cur" className="field-label">Current passcode</label>
      <input id="cur" name="current" type="password" autoComplete="current-password" autoCapitalize="none" required />
      <label htmlFor="nxt" className="field-label">New passcode</label>
      <input
        id="nxt"
        name="next"
        type="password"
        autoComplete="new-password"
        autoCapitalize="none"
        required
        minLength={LEAD_MIN_LENGTH}
        onChange={(e) => setStrength(passcodeStrength(e.target.value).label)}
        aria-describedby="nxt-strength"
      />
      <p className="hint" id="nxt-strength" aria-live="polite">
        {strength || `At least ${LEAD_MIN_LENGTH} characters. A few unrelated words work well.`}
      </p>
      <label htmlFor="cnf" className="field-label">New passcode again</label>
      <input id="cnf" name="confirm" type="password" autoComplete="new-password" autoCapitalize="none" required minLength={LEAD_MIN_LENGTH} />
      {state && (
        <p className={state.ok ? "banner ok" : "form-error"} role={state.ok ? "status" : "alert"}>
          <Icon name={state.ok ? "circleCheck" : "alert"} size="sm" />
          <span className="banner-body">{state.message}</span>
        </p>
      )}
      <SubmitButton className="btn ghost wide">Change my passcode</SubmitButton>
    </form>
  );
}

/**
 * The lead EA's recovery code: lets them set a new passcode from the sign-in screen ("Forgot passcode?") if they
 * forget theirs. Making one needs the current passcode; the code is shown only once.
 */
export function RecoveryCodeForm({ createdAt }: { createdAt: string | null }) {
  const [state, action] = useActionState<FormResult | null, FormData>(createRecoveryCode, null);
  const [formKey, setFormKey] = useState(0);
  const [shown, setShown] = useState<string | null>(null);
  useEffect(() => {
    if (state?.ok && state.code) {
      setShown(state.code);
      setFormKey((k) => k + 1);
    }
  }, [state?.stamp, state?.ok, state?.code]);

  if (shown) {
    return <RecoveryCodeReveal code={shown} onDone={() => setShown(null)} doneLabel="Done" />;
  }
  return (
    <form key={formKey} action={action} className="stack">
      <p className="hint">
        {createdAt
          ? `You have a recovery code (made ${createdAt}). Making a new one stops the old one working.`
          : "You don't have a recovery code yet. If you ever forget your passcode, it lets you set a new one from the sign-in screen."}
      </p>
      <label htmlFor="rc-cur" className="field-label">Your current passcode</label>
      <input id="rc-cur" name="current" type="password" autoComplete="current-password" autoCapitalize="none" required />
      {state && !state.ok && (
        <p className="form-error" role="alert">
          <Icon name="alert" size="sm" />
          <span className="banner-body">{state.message}</span>
        </p>
      )}
      <SubmitButton className="btn ghost wide">{createdAt ? "Make a new recovery code" : "Create a recovery code"}</SubmitButton>
    </form>
  );
}
