/** A grey outline of a screen while it loads: the navy header, then grouped-list rows with a time column. */
export default function Skeleton({ groups = 2, rows = 3 }: { groups?: number; rows?: number }) {
  return (
    <main aria-busy="true" aria-label="Loading">
      <div className="appbar skel-appbar">
        <div className="appbar-headline">
          <div>
            <div className="skel skel-short" />
            <div className="skel skel-title" />
            <div className="skel skel-short" />
          </div>
        </div>
      </div>
      {Array.from({ length: groups }, (_, g) => (
        <section className="section" key={g}>
          <div className="group-label">
            <div className="skel skel-short" />
          </div>
          <div className="group">
            {Array.from({ length: rows }, (_, r) => (
              <div className="skel-row" key={r}>
                <div className="skel skel-line" />
                <div>
                  <div className="skel skel-line" />
                  <div className="skel skel-short" />
                </div>
              </div>
            ))}
          </div>
        </section>
      ))}
      <span className="sr-only">Loading…</span>
    </main>
  );
}
