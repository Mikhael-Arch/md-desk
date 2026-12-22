"use client";
import Link, { useLinkStatus } from "next/link";
import { createPortal } from "react-dom";
import Skeleton from "./Skeleton";

/**
 * While a tapped link's page is loading, a grey outline of a page covers the screen (above the tab bar), so a tap
 * shows something at once instead of nothing. This is used instead of loading.tsx files: with one of those (or any
 * Suspense boundary around a page) Next's router.refresh(), which the live updates use, sometimes never redraws.
 */
function PendingSkeleton() {
  const { pending } = useLinkStatus();
  if (!pending || typeof document === "undefined") return null;
  return createPortal(
    <div className="nav-skeleton" data-testid="nav-skeleton">
      <Skeleton />
    </div>,
    document.body,
  );
}

export default function SkeletonLink(props: React.ComponentProps<typeof Link>) {
  const { children, ...rest } = props;
  return (
    <Link {...rest}>
      {children}
      <PendingSkeleton />
    </Link>
  );
}
