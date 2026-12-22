"use client";
import ActionForm from "@/components/ActionForm";
import SubmitButton from "@/components/SubmitButton";

const KIND: Record<string, string> = { decision: "Needs decision", meeting: "Meeting", fyi: "For your info" };

/** "+ Add to brief": the new item shows in the list straight away (with a clock until it's saved, even offline). */
export function AddItemForm({ date, buttonLabel, children }: { date: string; buttonLabel: string; children: React.ReactNode }) {
  return (
    <ActionForm
      op="addItem"
      makesItem
      className="stack"
      successToast="Added"
      pendingList={`brief-${date}`}
      pendingPreview={(fd) => {
        const title = String(fd.get("title") || "").trim();
        if (!title) return null;
        const time = String(fd.get("start_time") || fd.get("time_label") || "").trim();
        return { title, meta: `${KIND[String(fd.get("kind"))] ?? "Item"}${time ? ` · ${time}` : ""}` };
      }}
    >
      <input type="hidden" name="for_date" value={date} />
      {children}
      <SubmitButton className="btn">{buttonLabel}</SubmitButton>
    </ActionForm>
  );
}
