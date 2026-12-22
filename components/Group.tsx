/**
 * An iPhone-style grouped list: a section label above a rounded white group whose rows are split by hairlines.
 * Every direct child of the group is a row (use className="item" for list items). `note` goes under the group.
 */
export default function Group({
  label,
  action,
  className,
  groupClassName,
  id,
  note,
  children,
}: {
  label?: React.ReactNode;
  action?: React.ReactNode;
  className?: string;
  groupClassName?: string;
  id?: string;
  note?: React.ReactNode;
  children: React.ReactNode;
}) {
  return (
    <section className={`section${className ? ` ${className}` : ""}`} id={id}>
      {label && (
        <h2 className="group-label">
          {label}
          {action}
        </h2>
      )}
      <div className={`group${groupClassName ? ` ${groupClassName}` : ""}`}>{children}</div>
      {note && <p className="group-note">{note}</p>}
    </section>
  );
}
