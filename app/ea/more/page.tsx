import Link from "next/link";
import { requireRole } from "@/lib/auth";
import PushSetup from "@/components/PushSetup";
import SignOut from "@/components/SignOut";
import { MyCalendarLink } from "@/components/CalendarLink";
import ActionForm from "@/components/ActionForm";
import { resetMyCalendar } from "../calendar-actions";
import { getTimes } from "@/lib/schedule";
import SubmitButton from "@/components/SubmitButton";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon, { type IconName } from "@/components/Icon";
import AppearancePicker from "@/components/Appearance";
import { TIME_ZONE } from "@/lib/dates";
import { getBrand } from "@/lib/brand-server";

export const dynamic = "force-dynamic";

// leadOnly links are hidden from the co-EA (and the pages themselves refuse them too).
const LINKS: { href: string; icon: IconName; title: string; text: string; leadOnly?: boolean }[] = [
  { href: "/ea/summary", icon: "note", title: "End-of-day summary", text: "Done today, still pending, due tomorrow. Send it to the MD.", leadOnly: true },
  { href: "/ea/history", icon: "history", title: "History", text: "Look back at past briefs by date" },
  { href: "/boss/past", icon: "calendar", title: "Past days (MD's view)", text: "What the MD sees when looking back" },
  { href: "/ea/week", icon: "calendar", title: "Weekly view", text: "Decisions, follow-ups closed vs open, overdue by owner, briefs on time" },
  { href: "/ea/access", icon: "key", title: "Manage access", text: "Passcodes, the other EA, signed-in devices, activity", leadOnly: true },
  { href: "/ea/backup", icon: "download", title: "Backup", text: "Download your data as spreadsheet files (do this monthly)", leadOnly: true },
  { href: "/ea/status", icon: "activity", title: "System status", text: "Is everything working? Recent problems", leadOnly: true },
  { href: "/boss/help", icon: "help", title: "The MD's guide", text: "The one-screen guide the MD sees" },
];

export default async function MorePage() {
  const me = await requireRole("ea", "co_ea");
  const lead = me.role === "ea";
  const [times, brand] = await Promise.all([lead ? getTimes() : null, getBrand()]);
  const MD_ADDRESS = brand.mdAddress;
  const who = lead ? "Lead EA" : `EA · ${me.member_name}`;
  return (
    <main>
      <AppHeader title="More" summary={brand.orgName ? `${who} · ${brand.orgName}` : who} />

      <Group label="Tools">
        {LINKS.filter((l) => lead || !l.leadOnly).map((l) => (
          <Link key={l.href} href={l.href} className="row-link">
            <Icon name={l.icon} className="row-icon" />
            <span className="row-text">
              <span className="title">{l.title}</span>
              <span className="hint">{l.text}</span>
            </span>
            <Icon name="chevronRight" size="sm" className="chev" />
          </Link>
        ))}
      </Group>

      {times && (
        <Group label="Automatic times" id="times">
          <ActionForm op="saveAutoTimes" className="stack" reset={false} successToast="Saved">
            <p className="hint">Times are in {TIME_ZONE.replace(/_/g, " ")} time. A plan you schedule is sent at the first time; the MD&apos;s “Good morning, {MD_ADDRESS}. Today: …” reminder comes at the second (if today&apos;s plan was sent; if not, you are told instead).</p>
            <div className="grid2">
              <label className="field">
                <span className="field-label">Send scheduled plans at</span>
                <input name="auto_send_time" type="time" required defaultValue={times.autoSend} aria-label="Send scheduled plans at" />
              </label>
              <label className="field">
                <span className="field-label">MD&apos;s morning reminder at</span>
                <input name="md_reminder_time" type="time" required defaultValue={times.mdReminder} aria-label="MD's morning reminder at" />
              </label>
            </div>
            <SubmitButton className="btn ghost">Save times</SubmitButton>
            <p className="hint">A plan already scheduled keeps its time (use Change on the Today screen).</p>
          </ActionForm>
        </Group>
      )}

      <Group label="Appearance" note="Saved on this phone only. Automatic follows the phone's light or dark setting.">
        <AppearancePicker />
      </Group>

      <Group label="Notifications on this phone">
        <PushSetup detailed />
      </Group>

      <Group label="Your calendar">
        <div className="stack">
          <p className="hint">
            Your own link (not the MD&apos;s): every meeting, including briefs not sent yet, and all open follow-ups, including
            internal ones. See docs/PHONES.md for iPhone and Android steps.
          </p>
          <MyCalendarLink big={false} reset={resetMyCalendar} />
        </div>
      </Group>

      <Group label="This device">
        <div className="stack">
          <p className="hint">
            {me.device_label} · signed in as {lead ? "the lead EA" : `${me.member_name} (EA)`}
            {me.via_master ? " with the emergency master passcode" : ""}.
          </p>
          <SignOut label="Sign out of this device" />
        </div>
      </Group>
    </main>
  );
}
