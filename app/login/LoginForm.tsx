"use client";
import { useEffect, useState } from "react";
import { useFormStatus } from "react-dom";
import { BusyLabel } from "@/components/SubmitButton";
import { APP_NAME } from "@/lib/brand";

function Submit() {
  const { pending } = useFormStatus();
  return (
    <button className={`btn wide big${pending ? " is-busy" : ""}`} type="submit" disabled={pending} aria-busy={pending || undefined}>
      <BusyLabel pending={pending} pendingText="Signing in…">
        Sign in
      </BusyLabel>
    </button>
  );
}

export default function LoginForm({ action }: { action: (fd: FormData) => Promise<void> }) {
  const [standalone, setStandalone] = useState("0");
  const [iosBrowser, setIosBrowser] = useState(false);
  const [show, setShow] = useState(false);

  useEffect(() => {
    const isStandalone =
      window.matchMedia("(display-mode: standalone)").matches ||
      (navigator as unknown as { standalone?: boolean }).standalone === true;
    setStandalone(isStandalone ? "1" : "0");
    setIosBrowser(/iPhone|iPad|iPod/.test(navigator.userAgent) && !isStandalone);
  }, []);

  return (
    <form action={action} className="stack">
      <input type="hidden" name="standalone" value={standalone} />
      <label htmlFor="passcode">Passcode</label>
      <div className="pass-row">
        <input
          id="passcode"
          name="passcode"
          type={show ? "text" : "password"}
          autoComplete="current-password"
          autoCapitalize="none"
          autoCorrect="off"
          spellCheck={false}
          required
          autoFocus
        />
        <button type="button" className="btn ghost" onClick={() => setShow(!show)}>
          {show ? "Hide" : "Show"}
        </button>
      </div>
      <Submit />
      <p className="hint">You only need to do this once on each phone.</p>
      {iosBrowser && (
        <p className="hint">
          Using {APP_NAME} from your home screen? Open it from the home screen icon and sign in there. It keeps its own
          sign-in, separate from Safari.
        </p>
      )}
    </form>
  );
}
