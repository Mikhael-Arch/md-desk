import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { db, must } from "@/lib/db";
import { localDateTime } from "@/lib/dates";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import { actorOf, addedBy, getPeople, isLead, stampLabel } from "@/lib/team";
import Disclosure from "@/components/Disclosure";
import SubmitButton from "@/components/SubmitButton";
import NoteTools from "./NoteTools";
import LiveItem from "@/components/LiveItem";
import PendingItems from "@/components/PendingItems";
import AppHeader from "@/components/AppHeader";
import Icon from "@/components/Icon";
import QuickAddButton from "@/components/QuickAddButton";

export const dynamic = "force-dynamic";

type Note = {
  id: string;
  source: "paste" | "whisper";
  label: string | null;
  transcript: string;
  status: "new" | "done";
  suggestions: { kind: "item" | "task" | "decision"; title: string; detail?: string; owner?: string }[] | null;
  duration_seconds: number | null;
  created_at: string;
  created_by?: string | null;
  created_by_member?: string | null;
  updated_by?: string | null;
  updated_by_member?: string | null;
  updated_at?: string | null;
};

export default async function InboxPage({ searchParams }: { searchParams: Promise<{ show?: string; limit?: string }> }) {
  const a = actorOf(await requireRole("ea", "co_ea"));
  const sp = await searchParams;
  const show = sp.show === "done" ? "done" : "new";
  const limit = Math.min(Math.max(Number(sp.limit) || 30, 30), 500);
  const [notesRes, people] = await Promise.all([
    db().from("voice_notes").select("*").eq("status", show).order("created_at", { ascending: false }).limit(limit),
    getPeople(),
  ]);
  const notes = must(notesRes, "load voice notes") as Note[];

  return (
    <main>
      <AppHeader
        title="Voice notes"
        summary={show === "new" ? (notes.length === 0 ? "Nothing waiting" : `${notes.length === limit ? `${limit}+` : notes.length} to go through`) : "Notes you've finished with"}
        actions={<QuickAddButton />}
      >
        <div className="segmented" role="tablist">
          <Link href="/ea/inbox" className={show === "new" ? "active" : ""} role="tab" aria-selected={show === "new"}>To do</Link>
          <Link href="/ea/inbox?show=done" className={show === "done" ? "active" : ""} role="tab" aria-selected={show === "done"}>Done</Link>
        </div>
      </AppHeader>

      <Disclosure
        className="add card-like"
        summaryClassName="btn ghost wide"
        summary={
          <>
            <Icon name="note" size="sm" />
            Paste a transcript
          </>
        }
        defaultOpen={notes.length === 0 && show === "new"}
      >
        <ActionForm
          op="addVoiceNote"
          makesItem
          className="stack"
          pendingList="inbox"
          previewFrom={{ title: ["label", "transcript"], meta: "Pasted" }}
        >
          <p className="hint">
            In WhatsApp, press and hold the MD&apos;s voice note › <b>Transcribe</b>, then copy the text and paste it here.
            Or tap the microphone on your keyboard and repeat what the MD said.
          </p>
          <label className="field">
            <span className="field-label">Label</span>
            <input name="label" placeholder="For example: MD, 7:40am about suppliers" aria-label="Label" maxLength={120} />
          </label>
          <label className="field">
            <span className="field-label">Transcript</span>
            <textarea name="transcript" className="tall" placeholder="Paste the transcript or message here" required aria-label="Transcript" maxLength={20000} />
          </label>
          <SubmitButton className="btn">Add to inbox</SubmitButton>
        </ActionForm>
      </Disclosure>

      <section className="section">
        <h2 className="group-label">{show === "new" ? "To do" : "Done"}</h2>
        <div className="group">
          {notes.length === 0 && <p className="empty">{show === "new" ? "No voice notes waiting." : "Nothing marked done yet."}</p>}
          {show === "new" && <PendingItems list="inbox" className="item note-card" />}
          {notes.map((n) => (
            <LiveItem className="item note-card" key={n.id} oid={n.id} title={n.label ?? n.transcript.slice(0, 40)} sig={`${n.status}:${n.updated_at ?? ""}`}>
              <div className="meta">
                <span className="with-icon">
                  <Icon name={n.source === "whisper" ? "microphone" : "note"} size="xs" />
                  {n.source === "whisper" ? "Whisper" : "Pasted"}
                </span>
                <span className="tnum">{localDateTime(n.created_at)}</span>
                {n.duration_seconds ? <span className="tnum">{Math.max(1, Math.round(n.duration_seconds / 60))} min</span> : null}
              </div>
              {n.label && <h3 className="title note-label">{n.label}</h3>}
              <div className="by">{stampLabel(n, a, people)}</div>
              {n.source === "whisper" && <p className="hint">Machine transcript: names and Pidgin may be wrong. Check before using.</p>}
              <NoteTools transcript={n.transcript} suggestions={n.suggestions} label={n.label} />
              <div className="item-actions">
                <ActionForm op="setVoiceNoteStatus">
                  <input type="hidden" name="id" value={n.id} />
                  <input type="hidden" name="status" value={n.status === "new" ? "done" : "new"} />
                  <SubmitButton className={n.status === "new" ? "btn small" : "btn ghost small"} pendingText="Saving…">
                    {n.status === "new" ? (
                      <>
                        <Icon name="check" size="sm" />
                        Done with this note
                      </>
                    ) : (
                      "Move back to To do"
                    )}
                  </SubmitButton>
                </ActionForm>
                {(isLead(a) || addedBy(a, n)) && (
                  <ActionForm op="deleteVoiceNote">
                    <input type="hidden" name="id" value={n.id} />
                    <ConfirmButton message="Delete this transcript?" className="btn quiet small danger-text">Delete</ConfirmButton>
                  </ActionForm>
                )}
              </div>
            </LiveItem>
          ))}
        </div>
        {notes.length === limit && (
          <Link className="btn quiet wide" href={`/ea/inbox?${show === "done" ? "show=done&" : ""}limit=${limit + 30}`}>
            Show more
          </Link>
        )}
      </section>
    </main>
  );
}
