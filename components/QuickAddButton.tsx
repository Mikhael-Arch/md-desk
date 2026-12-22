"use client";
import Icon from "./Icon";
import { openQuickAdd, type QuickTab } from "./QuickAdd";

/** The brass + in the top-right of the EA header: opens the quick-add sheet. */
export default function QuickAddButton() {
  return (
    <button type="button" className="add-btn" aria-label="Quick add" onClick={() => openQuickAdd({})}>
      <Icon name="plus" />
    </button>
  );
}

/** An empty list's next step, e.g. "Add follow-up": opens the quick-add sheet on the right tab. */
export function AddFirst({ tab, children }: { tab: QuickTab; children: React.ReactNode }) {
  return (
    <button type="button" className="btn quiet start" onClick={() => openQuickAdd({ tab })}>
      <Icon name="plus" size="sm" />
      {children}
    </button>
  );
}
