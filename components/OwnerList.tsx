/** Suggestions for "Who" boxes: names that have had follow-ups before. Use with <input list="owners">. */
export default function OwnerList({ owners }: { owners: string[] }) {
  return (
    <datalist id="owners">
      {owners.map((o) => (
        <option key={o} value={o} />
      ))}
    </datalist>
  );
}
