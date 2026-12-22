import Link from "next/link";
import Icon from "./Icon";

/**
 * The navy bar at the top of every screen: date (13px), greeting or title (24px MD, 20px EA), and one summary line
 * in brass. Sub-screens get a back link instead of the date. `actions` sit top-right (the EA's + button).
 * `children` go under it inside the bar (e.g. the Today | Tomorrow switch).
 */
export default function AppHeader({
  date,
  title,
  titleClassName,
  summary,
  back,
  actions,
  md = false,
  children,
}: {
  date?: React.ReactNode;
  title: React.ReactNode;
  titleClassName?: string;
  summary?: React.ReactNode;
  back?: { href: string; label: string };
  actions?: React.ReactNode;
  md?: boolean;
  children?: React.ReactNode;
}) {
  return (
    <header className={`appbar${md ? " md" : ""}`}>
      {back && (
        <div className="appbar-top">
          <Link href={back.href} className="appbar-back">
            <Icon name="chevronLeft" />
            {back.label}
          </Link>
        </div>
      )}
      <div className="appbar-headline">
        <div>
          {date && <p className="date">{date}</p>}
          <h1 className={`appbar-title${titleClassName ? ` ${titleClassName}` : ""}`}>{title}</h1>
          {summary && <p className="appbar-summary">{summary}</p>}
        </div>
        {actions}
      </div>
      {children}
    </header>
  );
}
