"use client";
import { createContext, useRef, useState } from "react";
import type { ActionResult } from "@/lib/action-result";
import type { SyncOp } from "@/lib/sync-types";
import type { Effect } from "@/lib/offline/core";
import { defaultEffect, labelFor } from "@/lib/offline/labels";
import { queuedText, submitChange } from "@/lib/offline/runtime";
import Icon from "./Icon";

/** True while the surrounding ActionForm is saving (read by SubmitButton / ConfirmButton). */
export const FormPending = createContext(false);

function newKey(): string {
  try {
    return crypto.randomUUID();
  } catch {
    return `${Date.now().toString(36)}-${Math.random().toString(36).slice(2)}-${Math.random().toString(36).slice(2)}`;
  }
}

export function toast(text: string, undo?: { token: string; label: string }, opts: { long?: boolean } = {}) {
  window.dispatchEvent(new CustomEvent("md:toast", { detail: { text, undo, long: opts.long } }));
}

/** What an add shows in its list straight away, while it saves (see components/PendingItems.tsx). */
export type PendingPreview = { title: string; meta?: string };

/** The result a form's onSuccess gets. queued: saved on the phone, to be sent when the connection is back. */
export type FormResult = (ActionResult & { queued?: boolean }) | void;

/** A form's values as text (the outbox stores and sends these). */
export function fieldsOf(fd: FormData): Record<string, string> {
  const out: Record<string, string> = {};
  fd.forEach((v, k) => {
    if (typeof v === "string" && k !== "client_key") out[k] = v;
  });
  return out;
}

/** What an edit form STARTED with (its default values): conflicts are worked out against these. */
export function defaultsOf(form: HTMLFormElement): Record<string, string> {
  const out: Record<string, string> = {};
  for (const el of Array.from(form.elements)) {
    const f = el as HTMLInputElement | HTMLSelectElement | HTMLTextAreaElement;
    if (!f.name || f.disabled) continue;
    if (f instanceof HTMLInputElement) {
      if (f.type === "checkbox") out[f.name] = f.defaultChecked ? "on" : "";
      else if (f.type === "radio") {
        if (f.defaultChecked) out[f.name] = f.value;
      } else if (f.type !== "submit" && f.type !== "button") out[f.name] = f.defaultValue;
    } else if (f instanceof HTMLSelectElement) {
      const opt = Array.from(f.options).find((o) => o.defaultSelected) ?? f.options[0];
      out[f.name] = opt?.value ?? "";
    } else if (f instanceof HTMLTextAreaElement) out[f.name] = f.defaultValue;
  }
  return out;
}

/**
 * A form that saves a change and:
 * - with `op`, puts it in the phone's outbox first (lib/offline/runtime.ts): it survives the app being closed,
 *   shows at once (optimistic, with 🕓 until the server confirms it, then ✓), and is sent now or when the
 *   connection is back. Without a connection the form simply closes with "Saved on this phone…";
 * - without `op` (Manage access, System status), calls the server action directly (online only);
 * - can't be sent twice by a double tap; each change has a one-time id, so a retry never makes a duplicate;
 * - shows a clear message if the server refused it, and keeps what was typed so nothing is lost;
 * - tells a surrounding fold-out (Disclosure) to close, and can show a short "Saved" toast, only on success.
 */
export default function ActionForm({
  action,
  op,
  label,
  target,
  effect,
  base,
  captureBase,
  makesItem,
  children,
  className,
  reset = true,
  quiet = false,
  successToast,
  onSuccess,
  onStart,
  onFail,
  pendingList,
  pendingPreview,
  previewFrom,
  optimisticItemClass,
  id,
}: {
  action?: (fd: FormData) => Promise<ActionResult | void>;
  /** The change this form makes (sent through the outbox). */
  op?: SyncOp;
  /** Words for the outbox list; by default worked out from op and the title. */
  label?: string | ((fd: FormData) => string);
  /** The item it changes (by default the surrounding item's data-oid). */
  target?: string;
  /** How it shows on its item until confirmed (by default worked out from op). */
  effect?: Effect | ((fd: FormData) => Effect | null);
  /** What the screen showed: the values the change is based on (for conflicts). */
  base?: { version?: number | null; values?: Record<string, string> };
  /** An edit form: send its starting values (and version) as the base, for conflicts. */
  captureBase?: boolean;
  /** An add: later changes can refer to the new item before it's saved. */
  makesItem?: boolean;
  children: React.ReactNode;
  className?: string;
  reset?: boolean;
  /** No pop-up message on success: the screen shows the result itself. */
  quiet?: boolean;
  successToast?: string;
  onSuccess?: (r: FormResult) => void;
  /** Called the moment the form is sent, before the server answers. */
  onStart?: (fd: FormData) => void;
  /** Called with the message if saving failed. */
  onFail?: (message: string) => void;
  pendingList?: string;
  pendingPreview?: (fd: FormData) => PendingPreview | null;
  /** The same, for server pages (which can't pass functions): the first filled field of `title` is the title. */
  previewFrom?: { title: string[]; meta: string };
  optimisticItemClass?: string;
  id?: string;
}) {
  const busy = useRef(false);
  const formRef = useRef<HTMLFormElement>(null);
  const lastSubmitter = useRef<HTMLButtonElement | HTMLInputElement | null>(null);
  const [pending, setPending] = useState(false);
  const [error, setError] = useState<string | null>(null);

  function succeeded(form: HTMLFormElement, r: FormResult, text: string | undefined, undo?: { token: string; label: string }) {
    if (reset) form.reset();
    form.dispatchEvent(new CustomEvent("md:saved", { bubbles: true }));
    if ((text && !quiet) || undo) toast(quiet ? undo!.label : text || "Done", undo, { long: !!(r && r.ok && r.queued) });
    onSuccess?.(r);
  }

  async function onSubmit(e: React.FormEvent<HTMLFormElement>) {
    e.preventDefault();
    if (busy.current) return; // double tap
    const form = e.currentTarget;
    const fd = new FormData(form);
    const submitter = (e.nativeEvent as SubmitEvent).submitter as HTMLButtonElement | HTMLInputElement | null;
    if (submitter?.name) fd.set(submitter.name, submitter.value);
    lastSubmitter.current = submitter;
    fd.set("client_key", newKey());

    busy.current = true;
    setPending(true);
    setError(null);
    const failed = (message: string) => {
      setError(message);
      onFail?.(message);
    };
    onStart?.(fd);
    try {
      if (op) {
        const holder = form.closest<HTMLElement>("[data-oid]");
        const fields = fieldsOf(fd);
        const eff = typeof effect === "function" ? effect(fd) : effect ?? (optimisticItemClass ? { ...(defaultEffect(op, fields) ?? {}), cls: optimisticItemClass } : defaultEffect(op, fields));
        const preview = !pendingList ? null : pendingPreview ? pendingPreview(fd) : previewFrom ? previewOf(fd, previewFrom) : null;
        const r = await submitChange({
          op,
          fields,
          base: captureBase ? { version: Number(fields.version) || null, values: defaultsOf(form) } : base ?? null,
          label: typeof label === "function" ? label(fd) : label ?? labelFor(op, fields, holder?.dataset.title),
          target: target ?? holder?.dataset.oid ?? null,
          effect: eff,
          list: preview ? pendingList : null,
          preview,
          makesItem,
        });
        if (r.kind === "failed") return failed(r.error);
        if (r.kind === "done") {
          const res: ActionResult = { ok: true, message: r.message, undo: r.undo, id: r.id };
          return succeeded(form, res, r.message || successToast, r.undo);
        }
        if (r.kind === "queued") {
          const text = queuedText(op);
          return succeeded(form, { ok: true, message: text, queued: true }, text);
        }
        // Sent, but it needs the person (a conflict, "still send it?", deleted meanwhile): the banner at the top says so.
        return succeeded(form, { ok: true, message: r.entry.label, queued: true }, undefined);
      }
      const r = await action!(fd);
      if (r && r.ok === false) return failed(r.error);
      const text = (r && r.ok && r.message) || successToast;
      succeeded(form, r, text, r && r.ok ? r.undo : undefined);
    } catch (err) {
      if ((err as Error)?.message?.includes("NEXT_REDIRECT")) throw err;
      failed(
        typeof navigator !== "undefined" && navigator.onLine === false
          ? "You're offline, and this needs a connection. Your text is still here: try again when you have signal."
          : "Couldn't save. Check your connection and try again."
      );
    } finally {
      busy.current = false;
      setPending(false);
      form.dispatchEvent(new CustomEvent("md:settled", { bubbles: true }));
    }
  }

  return (
    <form ref={formRef} onSubmit={onSubmit} className={className} id={id} aria-busy={pending}>
      <FormPending.Provider value={pending}>{children}</FormPending.Provider>
      {error && (
        <div className="form-error" role="alert">
          <span className="with-icon">
            <Icon name="alert" size="xs" />
            <span>{error}</span>
          </span>
          <button type="button" className="btn quiet small start" onClick={() => {
              const b = lastSubmitter.current;
              formRef.current?.requestSubmit(b && b.isConnected && b.form === formRef.current ? b : undefined);
            }} disabled={pending}>
            <Icon name="refresh" size="sm" />
            Retry
          </button>
        </div>
      )}
    </form>
  );
}

/** A preview from plain data: the first filled field named in `title` (long text cut to 80 letters). */
function previewOf(fd: FormData, spec: { title: string[]; meta: string }): PendingPreview | null {
  for (const name of spec.title) {
    const v = String(fd.get(name) || "").trim();
    if (v) return { title: v.length > 80 ? v.slice(0, 80) : v, meta: spec.meta };
  }
  return null;
}
