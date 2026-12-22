"use client";
import { useContext } from "react";
import { useFormStatus } from "react-dom";
import { FormPending } from "./ActionForm";

/** A submit button that shows a spinner while saving (same width) and can't be tapped twice. */
export default function SubmitButton({
  children,
  className = "btn",
  pendingText = "Saving…",
  name,
  value,
  formAction,
}: {
  children: React.ReactNode;
  className?: string;
  pendingText?: string;
  name?: string;
  value?: string;
  formAction?: (fd: FormData) => void | Promise<void>;
}) {
  const { pending: native } = useFormStatus();
  const pending = useContext(FormPending) || native;
  return (
    <button
      type="submit"
      className={`${className}${pending ? " is-busy" : ""}`}
      disabled={pending}
      aria-busy={pending || undefined}
      name={name}
      value={value}
      formAction={formAction}
    >
      <BusyLabel pending={pending} pendingText={pendingText}>
        {children}
      </BusyLabel>
    </button>
  );
}

/** The words of a button, swapped for a spinner while it works (the words keep its width). */
export function BusyLabel({ pending, pendingText, children }: { pending: boolean; pendingText: string; children: React.ReactNode }) {
  return (
    <>
      <span className="btn-label">{children}</span>
      {pending && (
        <>
          <span className="btn-spinner" aria-hidden="true" />
          <span className="sr-only">{pendingText}</span>
        </>
      )}
    </>
  );
}
