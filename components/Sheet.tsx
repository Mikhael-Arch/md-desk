"use client";
import { useEffect } from "react";

/**
 * A bottom sheet: rounded top, a drag handle (tap it, the backdrop or Escape to close), the title, the content
 * (primary action last, within thumb reach) and Cancel as a quiet button.
 */
export default function Sheet({
  title,
  label,
  head,
  onClose,
  cancelLabel = "Cancel",
  children,
}: {
  title?: React.ReactNode;
  /** The dialog's name for screen readers (and tests). */
  label: string;
  /** Instead of a plain title (e.g. tabs). */
  head?: React.ReactNode;
  onClose: () => void;
  cancelLabel?: string;
  children: React.ReactNode;
}) {
  useEffect(() => {
    const onKey = (e: KeyboardEvent) => e.key === "Escape" && onClose();
    window.addEventListener("keydown", onKey);
    return () => window.removeEventListener("keydown", onKey);
  }, [onClose]);
  return (
    <div className="sheet-backdrop" onClick={onClose}>
      <div className="sheet" role="dialog" aria-modal="true" aria-label={label} onClick={(e) => e.stopPropagation()}>
        <button type="button" className="sheet-handle" aria-label="Close" onClick={onClose} />
        {head ?? (title && <h2 className="sheet-title">{title}</h2>)}
        {children}
        <button type="button" className="btn quiet sheet-cancel" onClick={onClose}>
          {cancelLabel}
        </button>
      </div>
    </div>
  );
}
