// The MD's own answers don't count as changes.
/** "New: Board meeting. Changed: Hire chef." for a re-send, so the MD knows what to look at. */
export function whatChanged(
  items: { title: string; created_at: string; updated_at: string | null; updated_by?: string | null }[],
  lastSent: string
): string {
  const since = new Date(lastSent).getTime();
  const added = items.filter((i) => new Date(i.created_at).getTime() > since).map((i) => i.title);
  const changed = items
    .filter((i) => new Date(i.created_at).getTime() <= since && i.updated_at && i.updated_by !== "boss" && new Date(i.updated_at).getTime() > since)
    .map((i) => i.title);
  const list = (xs: string[]) => (xs.length > 2 ? `${xs.slice(0, 2).join(", ")} and ${xs.length - 2} more` : xs.join(", "));
  const parts = [added.length ? `New: ${list(added)}.` : "", changed.length ? `Changed: ${list(changed)}.` : ""].filter(Boolean);
  return parts.length ? parts.join(" ") : "Some details were updated.";
}

