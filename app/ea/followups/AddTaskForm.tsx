"use client";
import ActionForm from "@/components/ActionForm";
import SubmitButton from "@/components/SubmitButton";

/** "+ New follow-up": it shows in the list straight away (with a clock until it's saved, even offline). */
export default function AddTaskForm({ children }: { children: React.ReactNode }) {
  return (
    <ActionForm
      op="addTask"
      makesItem
      className="stack"
      successToast="Follow-up added"
      pendingList="tasks"
      pendingPreview={(fd) => {
        const title = String(fd.get("title") || "").trim();
        const owner = String(fd.get("owner") || "").trim();
        return title ? { title, meta: owner || "Unassigned" } : null;
      }}
    >
      {children}
      <SubmitButton className="btn">Add follow-up</SubmitButton>
    </ActionForm>
  );
}
