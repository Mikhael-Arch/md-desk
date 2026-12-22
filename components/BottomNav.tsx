"use client";
import Link from "./SkeletonLink";
import { useEffect, useRef } from "react";
import { usePathname } from "next/navigation";
import Icon, { type IconName } from "./Icon";

export type NavItem = { href: string; label: string; icon: IconName; badge?: number };

/** Phone-style tab bar fixed to the bottom (EA: 5 tabs; MD: Today, Past days, Help). */
export default function BottomNav({ items }: { items: NavItem[] }) {
  const path = usePathname();
  const nav = useRef<HTMLElement>(null);
  // Publish the bar's real height (home-bar area included) as --nav-measured, so the page's bottom padding and the
  // floating bars clear it even when it grows taller than --nav-h (larger text, a long label).
  useEffect(() => {
    const el = nav.current;
    if (!el) return;
    const root = document.documentElement;
    const set = () => root.style.setProperty("--nav-measured", `${Math.ceil(el.getBoundingClientRect().height)}px`);
    set();
    const ro = new ResizeObserver(set);
    ro.observe(el);
    return () => {
      ro.disconnect();
      root.style.removeProperty("--nav-measured");
    };
  }, []);
  return (
    <nav className="bottomnav" aria-label="Main" ref={nav}>
      {items.map((it, i) => {
        const active = i === 0 ? path === it.href : path.startsWith(it.href);
        return (
          <Link key={it.href} href={it.href} className={active ? "active" : ""} aria-current={active ? "page" : undefined}>
            <Icon name={it.icon} />
            <span className="label">{it.label}</span>
            {!!it.badge && <span className="badge">{it.badge > 9 ? "9+" : it.badge}</span>}
          </Link>
        );
      })}
    </nav>
  );
}
