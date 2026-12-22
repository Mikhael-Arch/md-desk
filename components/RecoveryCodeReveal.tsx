"use client";
import { useState } from "react";
import IconText from "./IconText";

/**
 * A recovery code, shown only this once: Copy, and a required "I've saved it" tick before going on.
 * Used by the setup screen, "Forgot passcode?" and Manage access.
 */
export default function RecoveryCodeReveal({
  code,
  onDone,
  doneLabel = "Continue",
  busy = false,
}: {
  code: string;
  onDone: () => void;
  doneLabel?: string;
  busy?: boolean;
}) {
  const [copied, setCopied] = useState(false);
  const [saved, setSaved] = useState(false);

  async function copy() {
    try {
      await navigator.clipboard.writeText(code);
      setCopied(true);
    } catch {
      window.prompt("Copy your recovery code:", code);
    }
  }

  return (
    <div className="reveal" data-testid="recovery-reveal">
      <p className="hint">Your recovery code, shown only this once:</p>
      <p className="code recovery-code" data-testid="recovery-code">
        {code}
      </p>
      <p className="hint">
        If you ever forget your passcode, this code lets you set a new one (sign-in screen › Forgot passcode?). Write it
        down or keep it in a password manager, somewhere other than this phone. Anyone who has it can take over your
        account, so never send it to anyone.
      </p>
      <div className="row">
        <button className="btn ghost" type="button" onClick={copy}>
          <IconText icon={copied ? "check" : "copy"}>{copied ? "Copied" : "Copy"}</IconText>
        </button>
      </div>
      <label className="check">
        <input type="checkbox" checked={saved} onChange={(e) => setSaved(e.target.checked)} />
        <span>I&apos;ve saved it somewhere safe</span>
      </label>
      <button className="btn wide big" type="button" disabled={!saved || busy} aria-busy={busy || undefined} onClick={onDone}>
        {busy ? "Please wait…" : doneLabel}
      </button>
    </div>
  );
}
