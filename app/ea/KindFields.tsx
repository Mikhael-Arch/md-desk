import { DEFAULT_DURATION, DURATIONS } from "@/lib/calendar-config";
import type { BriefItem } from "@/lib/data";

/** The fields of a brief item (add and edit). */
export function KindFields({ item }: { item?: BriefItem }) {
  return (
    <>
      <div className="grid2">
        <select name="kind" defaultValue={item?.kind ?? "decision"} aria-label="Type">
          <option value="decision">Needs decision</option>
          <option value="meeting">Meeting</option>
          <option value="fyi">For your info</option>
        </select>
        <input name="start_time" type="time" defaultValue={item?.start_time?.slice(0, 5) ?? ""} aria-label="Start time" />
      </div>
      <input name="title" placeholder="What is it?" required defaultValue={item?.title ?? ""} aria-label="Title" maxLength={300} />
      <textarea name="detail" placeholder="Details, options, who is involved" defaultValue={item?.detail ?? ""} aria-label="Details" maxLength={4000} />
      <details className="more-fields" open={!!(item?.time_label || item?.location || (item?.duration_min && item.duration_min !== DEFAULT_DURATION))}>
        <summary>Meeting length, place, or a time in words</summary>
        <div className="grid2">
          <select name="duration_min" defaultValue={String(item?.duration_min ?? DEFAULT_DURATION)} aria-label="Length">
            {DURATIONS.map((d) => (
              <option key={d} value={d}>
                {d < 60 ? `${d} min` : `${d / 60} hour${d === 60 ? "" : "s"}`}
              </option>
            ))}
          </select>
          <input name="location" placeholder="Where (optional)" defaultValue={item?.location ?? ""} aria-label="Location" maxLength={200} />
        </div>
        <input
          name="time_label"
          placeholder="Time in words, e.g. after Jumat (optional)"
          defaultValue={item?.time_label ?? ""}
          aria-label="Time in words"
          maxLength={40}
        />
      </details>
    </>
  );
}
