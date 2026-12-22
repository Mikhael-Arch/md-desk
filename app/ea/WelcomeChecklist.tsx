import Link from "next/link";
import Group from "@/components/Group";
import IconText from "@/components/IconText";
import ActionForm from "@/components/ActionForm";
import SubmitButton from "@/components/SubmitButton";
import type { Welcome } from "@/lib/setup";
import { dismissWelcome } from "./access/actions";

/** Shown to the lead EA on Today after first-time setup, until they hide it. */
export default function WelcomeChecklist({ welcome }: { welcome: Welcome }) {
  const items: { done: boolean; body: React.ReactNode }[] = [
    {
      done: welcome.mdPasscode,
      body: (
        <>
          Set the MD&apos;s passcode › <Link href="/ea/access">More › Manage access</Link>
        </>
      ),
    },
    {
      done: welcome.coEa,
      body: (
        <>
          Add your co-EA (optional) › <Link href="/ea/access#other-ea">Manage access</Link>
        </>
      ),
    },
    { done: false, body: <>Turn on notifications on this phone (the button just below, or More)</> },
    { done: false, body: <>Install on your phone: Share › Add to Home Screen (iPhone), or ⋮ › Install app (Android)</> },
    { done: welcome.tokenRemoved, body: <>Remove SETUP_TOKEN from your hosting settings: it isn&apos;t needed any more</> },
  ];
  return (
    <Group label="Welcome! A few things to finish" id="welcome">
      <div className="stack" data-testid="welcome-checklist">
        <ul className="welcome-list">
          {items.map((it, i) => (
            <li key={i} className={it.done ? "done" : ""}>
              <IconText icon={it.done ? "circleCheck" : "chevronRight"}>{it.body}</IconText>
            </li>
          ))}
        </ul>
        <ActionForm action={dismissWelcome}>
          <SubmitButton className="btn quiet small">Hide this list</SubmitButton>
        </ActionForm>
      </div>
    </Group>
  );
}
