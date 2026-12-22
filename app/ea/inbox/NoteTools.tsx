"use client";
import { useMemo, useState } from "react";
import { openQuickAdd, type QuickTab } from "@/components/QuickAdd";
import Icon from "@/components/Icon";

type Suggestion = { kind: "item" | "task" | "decision"; title: string; detail?: string; owner?: string };

/** Split a transcript into sentences the EA can tap. */
export function splitSentences(text: string): string[] {
  return text
    .replace(/\r/g, "")
    .split(/\n+|(?<=[.!?])\s+(?=[A-Z0-9"'“(])/)
    .map((s) => s.trim())
    .filter(Boolean)
    .flatMap((s) =>
      // Machine transcripts often run on with commas: break long ones into tappable parts.
      s.length > 140 ? s.split(/(?<=[,;])\s+/).map((x) => x.trim()).filter(Boolean) : [s]
    );
}

function shorten(text: string, max = 120) {
  const t = text.replace(/\s+/g, " ").trim();
  return t.length <= max ? t : t.slice(0, max - 1).replace(/\s+\S*$/, "") + "…";
}

/** Tap sentences to pick them, then turn them into a brief item, follow-up or decision with the form pre-filled. */
export default function NoteTools({ transcript, suggestions, label }: { transcript: string; suggestions: Suggestion[] | null; label: string | null }) {
  const sentences = useMemo(() => splitSentences(transcript), [transcript]);
  const [picked, setPicked] = useState<number[]>([]);
  const [usedSuggestions, setUsed] = useState<number[]>([]);

  const toggle = (i: number) => setPicked((p) => (p.includes(i) ? p.filter((x) => x !== i) : [...p, i].sort((a, b) => a - b)));

  function make(tab: QuickTab) {
    let text = picked.map((i) => sentences[i]).join(" ");
    if (!text) {
      // Fall back to text highlighted with the phone's own selection handles.
      text = window.getSelection()?.toString().trim() ?? "";
    }
    if (!text) return;
    openQuickAdd({
      tab,
      title: shorten(text),
      detail: text.length > 120 ? text : label ? `From voice note: ${label}` : "From a voice note",
      source: "Voice note",
      onSaved: () => setPicked([]),
    });
  }

  const KIND_TAB: Record<Suggestion["kind"], QuickTab> = { item: "item", task: "task", decision: "decision" };
  const KIND_NAME: Record<Suggestion["kind"], string> = { item: "Brief item", task: "Follow-up", decision: "Decision" };

  return (
    <>
      <div className="transcript">
        {sentences.map((s, i) => (
          <button key={i} type="button" className={`sentence ${picked.includes(i) ? "on" : ""}`} onClick={() => toggle(i)}>
            {s}
          </button>
        ))}
      </div>
      {picked.length > 0 ? (
        <div className="selbar">
          <p className="hint">
            {picked.length} sentence{picked.length === 1 ? "" : "s"} picked. Turn into:
          </p>
          <div className="grid3">
            <button className="btn" type="button" onClick={() => make("item")}>Brief item</button>
            <button className="btn" type="button" onClick={() => make("task")}>Follow-up</button>
            <button className="btn" type="button" onClick={() => make("decision")}>Decision</button>
          </div>
          <button className="btn quiet small" type="button" onClick={() => setPicked([])}>Clear</button>
        </div>
      ) : (
        <p className="hint">Tap one or more sentences to turn them into an item.</p>
      )}

      {suggestions && suggestions.length > 0 && (
        <div className="stack">
          <p className="hint">Suggested items (from the laptop helper). Check them before adding:</p>
          {suggestions.map((s, i) => (
            <div className="suggestion" key={i}>
              <div className="meta">{KIND_NAME[s.kind]}{s.owner && ` · ${s.owner}`}</div>
              <div className="title">{s.title}</div>
              {s.detail && <div className="detail">{s.detail}</div>}
              <div className="row">
                {usedSuggestions.includes(i) ? (
                  <span className="status-line approve">
                    <Icon name="check" size="sm" />
                    Added
                  </span>
                ) : (
                  <button
                    type="button"
                    className="btn small"
                    onClick={() =>
                      openQuickAdd({
                        tab: KIND_TAB[s.kind],
                        title: s.title,
                        detail: [s.detail, s.owner ? `Owner: ${s.owner}` : null].filter(Boolean).join("\n"),
                        source: "Voice note",
                        onSaved: () => setUsed((u) => [...u, i]),
                      })
                    }
                  >
                    Review and add
                  </button>
                )}
              </div>
            </div>
          ))}
        </div>
      )}
    </>
  );
}
