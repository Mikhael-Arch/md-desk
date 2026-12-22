import { localDateTime } from "@/lib/dates";
import type { MovedLine } from "@/lib/item-view";
import ItemTools from "./ItemTools";
import PingStatus, { type PingView } from "./PingStatus";
import type { PickerItem } from "./TimePicker";
import Icon from "./Icon";

/** The new time, big, with "Moved by MD from 2:00 pm" underneath (EA screens). */
export function MovedBlock({ moved, now }: { moved: MovedLine | null; now: string }) {
  if (!moved) return null;
  return (
    <div className="moved">
      <div className="moved-time">
        <Icon name="clock" size="sm" />
        <span>{now}</span>
      </div>
      <div className="moved-from">
        Moved by {moved.by}
        {moved.from ? ` from ${moved.from}` : ""}
        {moved.note ? ` · “${moved.note}”` : ""}
      </div>
      {moved.history.length > 1 && (
        <details className="edit">
          <summary>All time changes ({moved.history.length})</summary>
          <ul className="log">
            {moved.history.map((h) => (
              <li key={h.when + h.text}>
                <span className="when">{localDateTime(h.when)}</span>
                {h.text}
              </li>
            ))}
          </ul>
        </details>
      )}
    </div>
  );
}

/** Today's ping status and the "Remind MD" / "Change time" buttons under a meeting or follow-up (EA screens). */
export function EaItemExtras({
  item,
  ping,
  blocked,
  mdPhoneOff,
  canMove,
  mdAddress,
}: {
  item: PickerItem & { title: string };
  ping: PingView | null;
  blocked: string | null;
  mdPhoneOff: boolean;
  canMove: boolean;
  /** How the app addresses the MD ("Sir", "Ma", a name). */
  mdAddress?: string;
}) {
  return (
    <>
      {ping && <PingStatus ping={ping} />}
      <ItemTools
        item={item}
        blocked={blocked}
        lastPingAt={ping?.sentAt ?? null}
        mdPhoneOff={mdPhoneOff}
        canMove={canMove}
        mdAddress={mdAddress}
      />
    </>
  );
}
