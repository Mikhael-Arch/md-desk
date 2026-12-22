"use client";
import { useEffect, useState } from "react";
import { concerns, markOf, useOffline } from "@/lib/offline/hooks";
import { discardEntry, retryEntry, submitChange } from "@/lib/offline/runtime";
import type { Entry } from "@/lib/offline/core";
import SyncMark from "./SyncMark";
import Icon from "./Icon";

/**
 * Items added on this phone that the screen doesn't show yet: at once while they save, and for as long as they
 * wait to be sent (offline, across closing the app). They show a clock, then a check once saved, and the real item takes
 * their place. Follow-ups and brief items made offline can be marked done or edited before they are sent
 * (those changes wait their turn, and use the item's real id once it has one).
 */
export default function PendingItems({ list, className = "item", kind }: { list: string; className?: string; kind?: "task" | "item" }) {
  const s = useOffline();
  const [, tick] = useState(0);
  const adds = s.entries.filter((e) => e.list === list && e.tempId && e.preview);
  const shownOnPage = (e: Entry) => !!(e.result?.id && typeof document !== "undefined" && document.querySelector(`[data-oid="${e.result.id}"]`));
  const visible = adds.filter((e) => !(e.state === "done" && shownOnPage(e)));
  const waitingForPage = adds.some((e) => e.state === "done" && !shownOnPage(e));
  // A saved item is replaced by the real one as soon as the screen shows it.
  useEffect(() => {
    if (!waitingForPage) return;
    const t = setInterval(() => tick((n) => n + 1), 400);
    return () => clearInterval(t);
  }, [waitingForPage]);

  return (
    <>
      {visible.map((e) => (
        <PendingOne key={e.id} entry={e} all={s.entries} idmap={s.idmap} className={className} kind={kind} />
      ))}
    </>
  );
}

function PendingOne({ entry, all, idmap, className, kind }: { entry: Entry; all: Entry[]; idmap: Record<string, string>; className: string; kind?: "task" | "item" }) {
  const oid = entry.tempId!;
  const [editing, setEditing] = useState(false);
  const related = all.filter((x) => x.id !== entry.id && !x.silent && concerns(x, oid, idmap));
  const mine = [entry, ...related];
  const mark = markOf(mine);
  const live = related.filter((x) => x.state === "waiting" || x.state === "sending" || x.state === "done");
  const cls = live.map((x) => x.effect?.cls).filter(Boolean).join(" ");
  const edit = [...live].reverse().find((x) => x.effect?.fields);
  const title = edit?.effect?.fields?.title || entry.preview!.title;
  const detail = edit?.effect?.fields?.detail ?? entry.fields.detail ?? "";
  const isDone = live.some((x) => x.op === "setTaskStatus" && x.fields.status === "done");
  const notSent = entry.state === "waiting" || entry.state === "sending";

  const editFields = (f: { title: string; detail: string }): Record<string, string> => {
    const base = { ...entry.fields };
    delete base.for_date_label;
    return { ...base, ...f, id: oid, version: "1" };
  };

  return (
    <div className={`${className} pending-item ${cls}`} data-oid={oid} data-sync={mark ?? undefined} aria-busy={notSent}>
      <SyncMark state={mark} />
      {entry.preview!.meta && <div className="meta">{entry.preview!.meta}</div>}
      <div className="title">{title}</div>
      {detail && <div className="detail">{detail}</div>}
      <div className={`hint with-icon${entry.state === "failed" ? " st-danger" : ""}`}>
        {entry.state === "failed" ? (
          <>
            <Icon name="alert" size="xs" />
            {/^Not (saved|sent)\b/.test(entry.result?.error ?? "") ? entry.result!.error : `Not saved: ${entry.result?.error ?? ""}`}
          </>
        ) : notSent ? (
          entry.offline ? (
            <>
              <Icon name="clock" size="xs" />
              Saved on this phone. It will be sent when you&apos;re back online.
            </>
          ) : (
            "Saving…"
          )
        ) : entry.state === "done" ? (
          <>
            <Icon name="check" size="xs" />
            Saved
          </>
        ) : null}
      </div>
      {entry.state === "failed" && (
        <div className="row">
          <button type="button" className="btn small" onClick={() => void retryEntry(entry.id)}>
            <Icon name="refresh" size="sm" />
            Retry
          </button>
          <button type="button" className="btn ghost small" onClick={() => void discardEntry(entry.id)}>
            Discard
          </button>
        </div>
      )}
      {(kind === "task" || kind === "item") && entry.state !== "failed" && !editing && (
        <div className="row">
          {kind === "task" && !isDone && (
            <button
              type="button"
              className="btn small"
              onClick={() =>
                void submitChange(
                  { op: "setTaskStatus", fields: { id: oid, status: "done" }, base: { values: { status: "open" } }, label: `Mark done: ${title}`, target: oid, effect: { cls: "is-done", note: "Done" } },
                  0
                )
              }
            >
              <Icon name="check" size="sm" />
              Done
            </button>
          )}
          <button type="button" className="btn ghost small" onClick={() => setEditing(true)}>
            Edit
          </button>
          {notSent && (
            <button type="button" className="btn ghost small danger-text" onClick={() => void discardEntry(entry.id)}>
              {kind === "task" ? "Delete" : "Remove"}
            </button>
          )}
        </div>
      )}
      {editing && (
        <form
          className="stack"
          onSubmit={(ev) => {
            ev.preventDefault();
            const fd = new FormData(ev.currentTarget);
            const f = { title: String(fd.get("title") || "").trim(), detail: String(fd.get("detail") || "").trim() };
            if (!f.title) return;
            setEditing(false);
            void submitChange(
              {
                op: kind === "task" ? "updateTask" : "updateItem",
                fields: editFields(f),
                base: { version: 1, values: { ...entry.fields } },
                label: `${kind === "task" ? "Edit follow-up" : "Edit"}: ${f.title}`,
                target: oid,
                effect: { fields: f, note: "Edited" },
              },
              0
            );
          }}
        >
          <input name="title" defaultValue={title} required aria-label="Title" maxLength={300} />
          <textarea name="detail" defaultValue={detail} aria-label="Details" maxLength={4000} />
          <div className="row">
            <button type="submit" className="btn small">
              Save changes
            </button>
            <button type="button" className="btn ghost small" onClick={() => setEditing(false)}>
              Cancel
            </button>
          </div>
        </form>
      )}
    </div>
  );
}
