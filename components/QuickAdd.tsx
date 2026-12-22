"use client";
import { useEffect, useRef, useState } from "react";
import ActionForm from "./ActionForm";
import SubmitButton from "./SubmitButton";
import Sheet from "./Sheet";

export type QuickTab = "item" | "task" | "decision";
export type QuickPrefill = { tab?: QuickTab; title?: string; detail?: string; source?: string; onSaved?: () => void };

/** Open the quick-add sheet from anywhere on the EA screen, optionally pre-filled. */
export function openQuickAdd(prefill: QuickPrefill = {}) {
  window.dispatchEvent(new CustomEvent<QuickPrefill>("md:quickadd", { detail: prefill }));
}

function Save({ label }: { label: string }) {
  return <SubmitButton className="btn wide big">{label}</SubmitButton>;
}

const TABS: { key: QuickTab; label: string }[] = [
  { key: "item", label: "Brief item" },
  { key: "task", label: "Follow-up" },
  { key: "decision", label: "Decision" },
];

/** The bottom sheet (opened by the + in the EA header, or openQuickAdd()) for adding a brief item, follow-up or decision in a few taps. */
export default function QuickAdd({ owners, today, tomorrow }: { owners: string[]; today: string; tomorrow: string }) {
  const [open, setOpen] = useState(false);
  const [tab, setTab] = useState<QuickTab>("item");
  const [prefill, setPrefill] = useState<QuickPrefill>({});
  const [formKey, setFormKey] = useState(0);
  // New brief items go to the day on screen (Today or Tomorrow); the EA can switch in the form.
  const [forDate, setForDate] = useState(today);
  const pickDay = () =>
    setForDate(window.location.pathname === "/ea" && new URLSearchParams(window.location.search).get("day") === "tomorrow" ? tomorrow : today);
  const firstField = useRef<HTMLInputElement>(null);

  useEffect(() => {
    const onOpen = (e: Event) => {
      const p = (e as CustomEvent<QuickPrefill>).detail || {};
      setPrefill(p);
      setTab(p.tab ?? "item");
      pickDay();
      setFormKey((k) => k + 1);
      setOpen(true);
    };
    window.addEventListener("md:quickadd", onOpen);
    return () => window.removeEventListener("md:quickadd", onOpen);
  }, []);

  useEffect(() => {
    if (!open) return;
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && setOpen(false);
    window.addEventListener("keydown", onKey);
    setTimeout(() => firstField.current?.focus(), 50);
    return () => window.removeEventListener("keydown", onKey);
  }, [open, tab]);

  function done() {
    prefill.onSaved?.();
    setOpen(false);
    setPrefill({});
    setFormKey((k) => k + 1);
  }

  if (!open) return null;
  return (
    <Sheet
      label="Quick add"
      onClose={() => setOpen(false)}
      head={
        <div className="segmented compact" role="tablist">
          {TABS.map((t) => (
            <button key={t.key} type="button" role="tab" aria-selected={tab === t.key} className={tab === t.key ? "active" : ""} onClick={() => setTab(t.key)}>
              {t.label}
            </button>
          ))}
        </div>
      }
    >
            {tab === "item" && (
              <ActionForm
                key={`i${formKey}`}
                op="addItem"
                makesItem
                className="stack"
                successToast="Brief item added"
                onSuccess={done}
                pendingList={`brief-${forDate}`}
                pendingPreview={(fd) => (String(fd.get("title") || "").trim() ? { title: String(fd.get("title")).trim(), meta: "Brief item" } : null)}
              >
                <div className="segmented compact day-pick" role="radiogroup" aria-label="Which day">
                  {[
                    [today, "Today"],
                    [tomorrow, "Tomorrow"],
                  ].map(([d, label]) => (
                    <button key={d} type="button" role="radio" aria-checked={forDate === d} className={forDate === d ? "active" : ""} onClick={() => setForDate(d)}>
                      {label}
                    </button>
                  ))}
                </div>
                <input type="hidden" name="for_date" value={forDate} />
                <div className="grid2">
                  <select name="kind" defaultValue="decision" aria-label="Type">
                    <option value="decision">Needs decision</option>
                    <option value="meeting">Meeting</option>
                    <option value="fyi">For your info</option>
                  </select>
                  <input name="time_label" placeholder="Time (optional)" aria-label="Time" />
                </div>
                <input ref={firstField} name="title" placeholder="What is it?" required defaultValue={prefill.title} aria-label="Title" />
                <textarea name="detail" placeholder="Details" defaultValue={prefill.detail} aria-label="Details" />
                <Save label={forDate === today ? "Add to today's brief" : "Add to tomorrow's brief"} />
              </ActionForm>
            )}

            {tab === "task" && (
              <ActionForm
                key={`t${formKey}`}
                op="addTask"
                makesItem
                className="stack"
                successToast="Follow-up added"
                onSuccess={done}
                pendingList="tasks"
                pendingPreview={(fd) => (String(fd.get("title") || "").trim() ? { title: String(fd.get("title")).trim(), meta: String(fd.get("owner") || "").trim() || "Unassigned" } : null)}
              >
                <input ref={firstField} name="title" placeholder="What needs to happen" required defaultValue={prefill.title} aria-label="Title" />
                <textarea name="detail" placeholder="Details (optional)" defaultValue={prefill.detail} aria-label="Details" />
                <div className="grid2">
                  <input name="owner" list="qa-owners" placeholder="Who" aria-label="Owner" />
                  <input name="due_date" type="date" aria-label="Due date" />
                </div>
                <div className="grid2">
                  <select name="priority" defaultValue="normal" aria-label="Priority">
                    <option value="high">High priority</option>
                    <option value="normal">Normal</option>
                    <option value="low">Low</option>
                  </select>
                  <input name="source" placeholder="Source" defaultValue={prefill.source} aria-label="Source" />
                </div>
                <Save label="Add follow-up" />
              </ActionForm>
            )}

            {tab === "decision" && (
              <ActionForm
                key={`d${formKey}`}
                op="addDecision"
                makesItem
                className="stack"
                successToast="Decision logged"
                onSuccess={done}
                pendingList="decisions"
                pendingPreview={(fd) => (String(fd.get("decision") || "").trim() ? { title: String(fd.get("decision")).trim(), meta: "Decision" } : null)}
              >
                <input ref={firstField} name="decision" placeholder="What was decided" required defaultValue={prefill.title} aria-label="Decision" />
                <textarea name="context" placeholder="Context" defaultValue={prefill.detail} aria-label="Context" />
                <div className="grid2">
                  <input name="owner" list="qa-owners" placeholder="Who acts on it" aria-label="Owner" />
                  <input name="due_date" type="date" aria-label="Due date" />
                </div>
                <label className="check">
                  <input type="checkbox" name="make_task" defaultChecked />
                  Also add as a follow-up
                </label>
                <Save label="Log decision" />
              </ActionForm>
            )}
            <datalist id="qa-owners">
              {owners.map((o) => (
                <option key={o} value={o} />
              ))}
            </datalist>
    </Sheet>
  );
}
