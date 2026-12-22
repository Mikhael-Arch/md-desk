"use client";
import { useEffect, useRef, useState } from "react";
import Banner from "./Banner";

/**
 * Guards an edit form against live updates: once someone starts typing in it, the form is frozen as it was
 * (nothing they typed is replaced, and the version it was opened at is kept, so a save can't overwrite the other
 * person's change). If the item changes meanwhile, it says "This item was changed by Chris. Reload it?".
 */
export default function LiveForm({ sig, changedBy, children }: { sig: string; changedBy: string; children: React.ReactNode }) {
  const [editing, setEditing] = useState(false);
  const [startSig, setStartSig] = useState<string | null>(null);
  const [resetKey, setResetKey] = useState(0);
  const saving = useRef(false);
  const [settledTick, setSettledTick] = useState(0);
  const snapshot = useRef(children);
  const sigRef = useRef(sig);
  sigRef.current = sig;
  if (!editing) snapshot.current = children;

  const start = () => {
    if (editing) return;
    setStartSig(sigRef.current);
    setEditing(true);
  };
  const box = useRef<HTMLDivElement>(null);
  useEffect(() => {
    const el = box.current;
    if (!el) return;
    const onSubmit = () => (saving.current = true);
    const onSaved = () => {
      setEditing(false);
      setStartSig(null);
    };
    const onSettled = () => {
      saving.current = false;
      setSettledTick((n) => n + 1);
    };
    el.addEventListener("submit", onSubmit, true);
    el.addEventListener("md:saved", onSaved);
    el.addEventListener("md:settled", onSettled);
    return () => {
      el.removeEventListener("submit", onSubmit, true);
      el.removeEventListener("md:saved", onSaved);
      el.removeEventListener("md:settled", onSettled);
    };
  }, []);

  void settledTick; // re-render after a save finishes, so a clash shows the notice
  const stale = editing && !saving.current && startSig !== null && startSig !== sig;
  return (
    <div ref={box} onInputCapture={start} onChangeCapture={start}>
      {stale && (
        <Banner icon="alert" tone="warn" className="live-stale" as="div" role="alert">
          <span>This item was changed by {changedBy}. Reload it?</span>
          <div className="row">
            <button
              type="button"
              className="btn small ghost"
              onClick={() => {
                setEditing(false);
                setStartSig(null);
                setResetKey((k) => k + 1);
              }}
            >
              Reload it
            </button>
            <span className="hint">(what you typed here will be replaced)</span>
          </div>
        </Banner>
      )}
      <div key={resetKey}>{editing ? snapshot.current : children}</div>
    </div>
  );
}
