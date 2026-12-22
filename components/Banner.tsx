import type { ReactNode } from "react";
import Icon, { type IconName } from "./Icon";

type Tone = "warn" | "ok" | "readonly" | "note";

/**
 * A notice box: an icon, then all the text in one wrapper (.banner-body: flex 1, min-width 0) so it flows as a
 * normal paragraph. Never put text straight beside the icon in a flex row: with `overflow-wrap: anywhere` each loose
 * piece (plain text, a <b>, a ›) becomes its own flex item and can shrink to one letter per line.
 * The default body is one paragraph (inline text and <b> flow together). `as="div"` when the body holds blocks
 * (paragraphs, buttons in a .row): the body is then a <div> that stacks them with a small gap.
 */
export default function Banner({
  icon,
  tone,
  as = "p",
  className,
  role,
  testId,
  after,
  children,
}: {
  icon?: IconName;
  tone?: Tone;
  as?: "p" | "div";
  className?: string;
  role?: "status" | "alert";
  testId?: string;
  /** Shown after the text, outside the body (e.g. a sync mark). */
  after?: ReactNode;
  children: ReactNode;
}) {
  const Tag = as;
  const Body = as === "p" ? "span" : "div";
  return (
    <Tag className={["banner", tone, className].filter(Boolean).join(" ")} role={role} data-testid={testId}>
      {icon && <Icon name={icon} />}
      <Body className={as === "p" ? "banner-body banner-text" : "banner-body"}>{children}</Body>
      {after}
    </Tag>
  );
}
