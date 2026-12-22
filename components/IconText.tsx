import type { ReactNode } from "react";
import Icon, { type IconName } from "./Icon";

/**
 * An icon and its text, for any flex row (.with-icon, the offline and update bars, status lines). The text goes in
 * one wrapper (.icon-text, min-width 0) so mixed pieces (plain text, <b>, ›, a button) wrap together as one
 * paragraph instead of each becoming a flex item squeezed to one letter per line. For notice boxes use Banner.
 */
export default function IconText({ icon, size = "sm", children }: { icon: IconName; size?: "xs" | "sm" | "md"; children: ReactNode }) {
  return (
    <>
      <Icon name={icon} size={size} />
      <span className="icon-text">{children}</span>
    </>
  );
}
