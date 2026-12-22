"use client";
import { useContext } from "react";
import { useFormStatus } from "react-dom";
import { FormPending } from "./ActionForm";
import { BusyLabel } from "./SubmitButton";

/** A submit button that asks "Are you sure?" first. Use inside a form. */
export default function ConfirmButton({
  children,
  message,
  className = "btn ghost small",
  name,
  value,
}: {
  children: React.ReactNode;
  message: string;
  className?: string;
  name?: string;
  value?: string;
}) {
  const { pending: native } = useFormStatus();
  const pending = useContext(FormPending) || native;
  return (
    <button
      type="submit"
      className={`${className}${pending ? " is-busy" : ""}`}
      name={name}
      value={value}
      disabled={pending}
      aria-busy={pending || undefined}
      onClick={(e) => {
        if (!window.confirm(message)) e.preventDefault();
      }}
    >
      <BusyLabel pending={pending} pendingText="Working…">
        {children}
      </BusyLabel>
    </button>
  );
}
