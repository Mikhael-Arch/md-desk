import { redirect } from "next/navigation";
import { getRole } from "@/lib/auth";
import AppHeader from "@/components/AppHeader";
import Group from "@/components/Group";
import Icon from "@/components/Icon";
import AppearancePicker from "@/components/Appearance";
import { APP_NAME } from "@/lib/brand";

export const dynamic = "force-dynamic";

// One-screen guide for the MD, in plain language (the EAs see it too, from More).
export default async function HelpPage() {
  const role = await getRole();
  if (!role) redirect("/login");
  const md = role === "boss";
  return (
    <main className="help">
      <AppHeader
        md={md}
        back={md ? undefined : { href: "/ea/more", label: "More" }}
        title={`How to use ${APP_NAME}`}
        summary={md ? "A one-minute guide" : "The guide the MD sees"}
      />

      <Group label="Every morning">
        <p>You&apos;ll get a notification when today&apos;s plan is ready. Tap it to open {APP_NAME}.</p>
      </Group>

      <Group label="Your plan has three parts">
        <ul>
          <li>
            <b>Needs your decision</b> (at the top): for each one, tap a button.
          </li>
          <li>
            <b>Meetings</b>: in time order.
          </li>
          <li>
            <b>For your information</b>: nothing to do, just to read.
          </li>
        </ul>
      </Group>

      <Group label="The three buttons" note="Tapped the wrong one? Tap Change answer under it.">
        <ul className="legend">
          <li>
            <span className="status-line approve">
              <Icon name="check" size="sm" />
              Approve
            </span>
            <span>Go ahead.</span>
          </li>
          <li>
            <span className="status-line discuss">
              <Icon name="message" size="sm" />
              Discuss
            </span>
            <span>Let&apos;s talk first. You can add a short note.</span>
          </li>
          <li>
            <span className="status-line delegate">
              <Icon name="forward" size="sm" />
              Delegate
            </span>
            <span>Pick who should handle it. It becomes a follow-up your EA tracks.</span>
          </li>
        </ul>
      </Group>

      <Group label="Follow-ups">
        <p>Under your plan you can see everything still open, who is on it, and what is overdue (in red).</p>
      </Group>

      <Group label="Reminders and changing a time">
        <p>
          Your EA can send you a quick reminder about a meeting or follow-up. Tap it to open the item, then tap <b>Got it</b> so
          your EA knows you&apos;ve seen it.
        </p>
        <p>
          Running late? Tap <b>Change time</b> and choose, for example, <b>+30 min (2:30 pm)</b>. Each choice shows the new time.
          It changes straight away, your EAs are told, and you&apos;ll get a reminder 10 minutes before the new time.
        </p>
      </Group>

      <Group label="End of the day">
        <p>Your EA may send a short summary: what was done, what is pending, and what is due tomorrow.</p>
      </Group>

      <Group label="Past days">
        <p>
          Tap <b>Past days</b> in the bar at the bottom to look back: your answers, meetings, follow-ups closed and the end-of-day
          summary for each day. You can search too. Past days can&apos;t be changed; just ask your EA.
        </p>
      </Group>

      <Group label="Your calendar">
        <p>
          Tap <b>Add to my calendar</b> at the bottom of your plan, then <b>Subscribe</b>. Your meetings and follow-ups will appear in
          your phone&apos;s calendar with reminders, and update by themselves. Your EA can help you set it up.
        </p>
      </Group>

      <Group label="Appearance">
        <AppearancePicker />
      </Group>

      <Group label="Good to know">
        <ul>
          <li>You don&apos;t need to sign in again. Your phone remembers you.</li>
          <li>Always open {APP_NAME} from the icon on your home screen.</li>
          <li>Lost your phone or forgot the passcode? Tell your EA, who can sign the old phone out and give you a new passcode in seconds.</li>
        </ul>
      </Group>
    </main>
  );
}
