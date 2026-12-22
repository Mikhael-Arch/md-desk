import Link from "next/link";
import { requireRole } from "@/lib/auth";
import { hasStoredPasscode } from "@/lib/access";
import { db, must } from "@/lib/db";
import { localDateTime } from "@/lib/dates";
import { activeCoEas, getSetting } from "@/lib/team";
import ActionForm from "@/components/ActionForm";
import ConfirmButton from "@/components/ConfirmButton";
import SubmitButton from "@/components/SubmitButton";
import { BossPasscodeForm, EaPasscodeForm, RecoveryCodeForm } from "./AccessForms";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import CalendarLink from "@/components/CalendarLink";
import { ensureFeed, feedUrls, getFeed } from "@/lib/calendar";
import { requestOrigin } from "@/lib/origin";
import { resetCoEaCalendar, resetMdCalendar } from "../calendar-actions";
import { addCoEa, removeCoEa, renameCoEa, revokeAllBossDevices, revokeAllMemberDevices, revokeDevice, saveLeadName } from "./actions";
import { APP_NAME } from "@/lib/brand";
import { getBrand } from "@/lib/brand-server";
import { recoveryInfo } from "@/lib/setup";
import { envPasscode } from "@/lib/env";

export const dynamic = "force-dynamic";

const EVENT: Record<string, string> = {
  signin: "Signed in",
  failed: "Wrong passcode",
  locked: "Sign-in paused",
  signout: "Signed out",
  revoked: "Device signed out",
  passcode_changed: "Passcode changed",
  member_added: "EA added",
  member_removed: "EA access removed",
  setup: "Site set up",
  recovered: "Passcode reset with the recovery code",
  recovery_created: "Recovery code made",
  recovery_failed: "Wrong recovery code",
};

type Sess = { id: string; role: "ea" | "co_ea" | "boss"; member_id: string | null; device_label: string | null; via_master: boolean; created_at: string; last_seen_at: string };

export default async function AccessPage({ searchParams }: { searchParams: Promise<{ changes?: string }> }) {
  const me = await requireRole("ea");
  const changesLimit = Math.min(Math.max(Number((await searchParams).changes) || 20, 20), 500);
  const [sessionsRes, eventsRes, bossHasPasscode, coEas, leadName, membersRes, activityRes] = await Promise.all([
    db()
      .from("sessions")
      .select("id, role, member_id, device_label, via_master, created_at, last_seen_at")
      .is("revoked_at", null)
      .order("last_seen_at", { ascending: false }),
    db().from("auth_events").select("*").order("created_at", { ascending: false }).limit(20),
    hasStoredPasscode("boss"),
    activeCoEas(),
    getSetting("lead_name"),
    db().from("team_members").select("id, name, passcode_hash"),
    db().from("team_activity").select("id, actor_name, summary, created_at").order("created_at", { ascending: false }).limit(changesLimit),
  ]);
  const sessions = must(sessionsRes, "load signed-in devices") as Sess[];
  const events = must(eventsRes, "load activity") as { id: string; kind: string; role: string | null; device_label: string | null; detail: string | null; created_at: string }[];
  const members = must(membersRes, "load the team") as { id: string; name: string; passcode_hash: string | null }[];
  const activity = must(activityRes, "load changes") as { id: string; actor_name: string; summary: string; created_at: string }[];
  const nameOf = new Map(members.map((m) => [m.id, m.name]));
  const roleLabel = (s: { role: string; member_id?: string | null }) =>
    s.role === "boss" ? "MD" : s.role === "co_ea" ? `EA · ${(s.member_id && nameOf.get(s.member_id)) || "other EA"}` : "Lead EA (you)";
  const bossCount = sessions.filter((s) => s.role === "boss").length;
  const coEa = coEas[0] ?? null;
  const coEaHasPasscode = !!members.find((m) => m.id === coEa?.id)?.passcode_hash;
  const coEaDevices = coEa ? sessions.filter((s) => s.member_id === coEa.id).length : 0;
  const [mdFeed, coEaFeed, origin, brand, recovery] = await Promise.all([
    ensureFeed("boss"),
    coEa ? getFeed("co_ea", coEa.id) : null,
    requestOrigin(),
    getBrand(),
    recoveryInfo(),
  ]);
  const MD_ADDRESS = brand.mdAddress;
  const mdCal = feedUrls(origin, mdFeed.token);

  return (
    <main>
      <AppHeader back={{ href: "/ea/more", label: "More" }} title="Manage access" summary="Passcodes, devices and activity" />

      <Group label={<>The MD&apos;s passcode</>}>
        <div className="stack">
        <BossPasscodeForm hasStored={bossHasPasscode} mdAddress={MD_ADDRESS} starterWorks={!!envPasscode("BOSS_PASSCODE")} />
        </div>
      </Group>

      <Group label={<>The MD&apos;s calendar link</>} id="md-calendar">
        <div className="stack">
        <p className="hint">
          Puts the MD&apos;s meetings and follow-ups (the ones marked &ldquo;On MD&apos;s calendar&rdquo;) in their phone&apos;s calendar, with
          reminders. Only sent briefs are included. Anyone with this link can read this calendar, so send it only to the MD.
        </p>
        <CalendarLink
          webcal={mdCal.webcal}
          https={mdCal.https}
          label="Open in this phone's calendar"
          big={false}
          whatsappText={`Good day, ${MD_ADDRESS}. Tap this link on your iPhone and choose Subscribe. Your meetings and follow-ups from ${APP_NAME} will then appear in your calendar with reminders:`}
        />
        <p className="hint">
          {mdFeed.last_fetched_at ? `Last checked by a calendar: ${localDateTime(mdFeed.last_fetched_at)}.` : "No calendar has used this link yet."}
        </p>
        <ActionForm action={resetMdCalendar}>
          <ConfirmButton
            message="Make a new link? The old one stops working straight away, and the MD will need to add the new one to their calendar."
            className="btn quiet small danger-text"
          >
            Reset the MD&apos;s calendar link
          </ConfirmButton>
        </ActionForm>
        </div>
      </Group>

      <Group label={<>The other EA</>} id="other-ea">
        <div className="stack">
        {!coEa ? (
          <ActionForm action={addCoEa} className="stack">
            <p className="hint">
              Give the MD&apos;s other EA their own access. They can add items to today&apos;s brief, follow-ups, decisions and
              inbox notes. Only you can send the brief and manage access.
            </p>
            <label htmlFor="coea-name" className="field-label">Their name</label>
            <input id="coea-name" name="name" required maxLength={60} placeholder="e.g. C. Okafor" autoComplete="off" />
            <SubmitButton className="btn wide">Add</SubmitButton>
          </ActionForm>
        ) : (
          <div className="stack">
            <ActionForm action={renameCoEa} className="search-row" reset={false}>
              <input type="hidden" name="member_id" value={coEa.id} />
              <input name="name" defaultValue={coEa.name} aria-label="Their name" maxLength={60} />
              <SubmitButton className="btn ghost small">Save name</SubmitButton>
            </ActionForm>
            <BossPasscodeForm hasStored={coEaHasPasscode} member={{ id: coEa.id, name: coEa.name }} />
            <p className="hint">
              {coEaDevices} device{coEaDevices === 1 ? "" : "s"} signed in. Their sign-ins are in the activity list below.
            </p>
            <div className="row">
              {coEaDevices > 0 && (
                <ActionForm action={revokeAllMemberDevices}>
                  <input type="hidden" name="member_id" value={coEa.id} />
                  <ConfirmButton message={`Sign out all of ${coEa.name}'s devices?`} className="btn ghost small">
                    Sign out all their devices ({coEaDevices})
                  </ConfirmButton>
                </ActionForm>
              )}
              {coEaFeed && (
                <ActionForm action={resetCoEaCalendar}>
                  <input type="hidden" name="member_id" value={coEa.id} />
                  <ConfirmButton message={`Make a new calendar link for ${coEa.name}? Their old one stops working.`} className="btn ghost small">
                    Reset their calendar link
                  </ConfirmButton>
                </ActionForm>
              )}
              <ActionForm action={removeCoEa}>
                <input type="hidden" name="member_id" value={coEa.id} />
                <ConfirmButton
                  message={`Remove ${coEa.name}'s access? Their phones are signed out straight away. Everything they added stays.`}
                  className="btn quiet small danger-text"
                >
                  Remove their access
                </ConfirmButton>
              </ActionForm>
            </div>
          </div>
        )}
        </div>
      </Group>

      <Group label={<>Your name</>}>
        <div className="stack">
        <ActionForm action={saveLeadName} className="search-row" reset={false}>
          <input name="name" defaultValue={leadName ?? ""} placeholder="e.g. A. Bello" aria-label="Your name" maxLength={60} />
          <SubmitButton className="btn ghost small">Save</SubmitButton>
        </ActionForm>
        <p className="hint">The other EA sees “Added by {leadName || "the lead EA"}” on things you add. The MD never sees names.</p>
        </div>
      </Group>

      <Group label="Signed-in devices">
        {sessions.length === 0 && <p className="empty">No devices signed in.</p>}
        {sessions.map((s) => (
          <div className="item" key={s.id}>
            <div className="meta">
              <span className={`pill ${s.role === "boss" ? "md" : ""}`}>{roleLabel(s)}</span>
              {s.id === me.id && <span className="pill approve">This device</span>}
              {s.via_master && <span className="pill">Master passcode</span>}
            </div>
            <div className="title">{s.device_label || "Unknown device"}</div>
            <div className="detail">
              First signed in {localDateTime(s.created_at)}
              <br />
              Last used {localDateTime(s.last_seen_at)}
            </div>
            <ActionForm action={revokeDevice} className="row">
              <input type="hidden" name="id" value={s.id} />
              <ConfirmButton
                message={
                  s.id === me.id
                    ? "Sign out this device (the one you're using)?"
                    : `Sign out ${s.device_label || "this device"}? They'll need the passcode to get back in.`
                }
              >
                Sign out this device
              </ConfirmButton>
            </ActionForm>
          </div>
        ))}
        {bossCount > 0 && (
          <ActionForm action={revokeAllBossDevices} className="stack">
            <ConfirmButton
              className="btn danger wide"
              message={`Sign out all ${bossCount} of the MD's devices? Use this if their phone is lost. Then set a new passcode.`}
            >
              Sign out all of the MD&apos;s devices ({bossCount})
            </ConfirmButton>
          </ActionForm>
        )}
      </Group>

      <Group label={<>Your passcode</>}>
        <div className="stack">
        <EaPasscodeForm />
        </div>
      </Group>

      <Group label={<>Your recovery code</>} id="recovery">
        <div className="stack">
        {recovery.tableMissing ? (
          <p className="hint">Run the newest upgrade file in Supabase (supabase/migrations/) to use recovery codes.</p>
        ) : (
          <RecoveryCodeForm createdAt={recovery.createdAt ? localDateTime(recovery.createdAt) : null} />
        )}
        </div>
      </Group>

      <Group label={<>Sign-in activity</>}>
        <div className="stack">
        <p className="hint">The last 20 sign-ins, wrong passcodes and changes. Only you can see this.</p>
        {events.length === 0 && <p className="empty">Nothing yet.</p>}
        <ul className="log">
          {events.map((e) => (
            <li key={e.id} className={e.kind === "failed" || e.kind === "locked" ? "bad" : ""}>
              <span className="when">{localDateTime(e.created_at)}</span>
              <span>
                <b>{EVENT[e.kind] ?? e.kind}</b>
                {e.role && ` · ${roleLabel({ role: e.role })}`}
                {e.device_label && ` · ${e.device_label}`}
                {e.detail && <span className="hint"> ({e.detail})</span>}
              </span>
            </li>
          ))}
        </ul>
        </div>
      </Group>

      <Group label={<>Changes and offline clashes</>} id="changes">
        <div className="stack">
        <p className="hint">
          Everything the other EA added, changed or removed, and every change made offline that clashed with someone
          else&apos;s, with how it was settled. Only you can see this.
        </p>
        {activity.length === 0 && <p className="empty">Nothing yet.</p>}
        <ul className="log">
          {activity.map((c) => (
            <li key={c.id}>
              <span className="when">{localDateTime(c.created_at)}</span>
              <span>
                <b>{c.actor_name}</b> {c.summary}
              </span>
            </li>
          ))}
        </ul>
        {activity.length === changesLimit && (
          <Link className="btn quiet wide" href={`/ea/access?changes=${changesLimit + 50}#changes`}>
            Show more
          </Link>
        )}
        </div>
      </Group>

      <Group label={<>If a passcode is forgotten</>}>
        <div className="stack">
        <p>
          <b>The MD or the other EA forgot theirs:</b> set a new one above and send it with WhatsApp.
        </p>
        <p>
          <b>You forgot yours:</b> on the sign-in screen, tap <b>Forgot passcode?</b> and enter your <b>recovery code</b>{" "}
          (make one above if you haven&apos;t). Whoever runs the hosting can also sign in with the emergency passcode
          (<code>EA_EMERGENCY_PASSCODE</code> in the hosting settings), if one is set.
        </p>
        <p className="hint">Passcodes are not case-sensitive, and spaces count the same as hyphens.</p>
        </div>
      </Group>
    </main>
  );
}
