import { requireRole } from "@/lib/auth";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import { APP_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

const TABLES = [
  { t: "tasks", label: "Follow-ups" },
  { t: "decisions", label: "Decisions" },
  { t: "briefs", label: "Briefs (dates, notes, sent times)" },
  { t: "brief_items", label: "Brief items and the MD's answers" },
  { t: "day_summaries", label: "End-of-day summaries" },
  { t: "voice_notes", label: "Voice note transcripts" },
  { t: "auth_events", label: "Sign-in activity" },
  { t: "team_members", label: "Names of the EAs (no passcodes)" },
  { t: "team_activity", label: "Changes and offline clashes" },
];

export default async function BackupPage() {
  await requireRole("ea");
  return (
    <main>
      <AppHeader back={{ href: "/ea/more", label: "More" }} title="Backup" summary="Download your data once a month" />
      <Group
        note={
          <>
            Best done on your laptop. Passcodes, sign-in keys and calendar links are never included. To put a backup back,
            see docs/MAINTENANCE.md › Restore drill.
          </>
        }
      >
        <p>
          Once a month (for example on the 1st), download each file below. They open in Excel, Numbers or Google
          Sheets. Save them in a folder like <b>{APP_NAME} backups › 2026-12</b> on your laptop or Google Drive.
        </p>
      </Group>
      <Group label="Files">
        {TABLES.map((x) => (
          <a key={x.t} href={`/api/export?table=${x.t}`} className="row-link" download>
            <span className="row-text">
              <span className="title">{x.label}</span>
              <span className="hint">{x.t}.csv</span>
            </span>
            <Icon name="download" className="chev" />
          </a>
        ))}
      </Group>
    </main>
  );
}
