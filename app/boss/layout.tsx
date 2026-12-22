import { getSession, personOf } from "@/lib/auth";
import LiveSync from "@/components/LiveSync";
import OfflineRoot from "@/components/OfflineRoot";
import Toaster from "@/components/Toaster";
import BottomNav, { type NavItem } from "@/components/BottomNav";

const MD_TABS: NavItem[] = [
  { href: "/boss", label: "Today", icon: "sun" },
  { href: "/boss/past", label: "Past days", icon: "history" },
  { href: "/boss/help", label: "Help", icon: "help" },
];

// The MD's screens (some are also opened by the EAs: Past days, the summary, Help). Each page checks who may see it;
// this only keeps an open screen up to date for whoever is signed in, and makes it work offline.
// The MD gets a tab bar (Today, Past days, Help); the EAs opening these screens get a back link instead.
export default async function BossLayout({ children }: { children: React.ReactNode }) {
  const session = await getSession();
  const md = session?.role === "boss";
  return (
    <div className={md ? "with-md-nav" : undefined}>
      {session && <OfflineRoot person={personOf(session)} renderedAt={new Date().toISOString()} big={md} />}
      {children}
      {session && <LiveSync />}
      {session && <Toaster />}
      {md && <BottomNav items={MD_TABS} />}
    </div>
  );
}
