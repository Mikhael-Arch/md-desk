"use client";
// Last-resort screen if even the main layout fails. It loads the styles itself, because the layout didn't run.
import "./theme.css";
import "./globals.css";
import { APP_NAME } from "@/lib/brand";

export default function GlobalError({ reset }: { error: Error & { digest?: string }; reset: () => void }) {
  return (
    <html lang="en">
      <body>
        <main>
          <header className="appbar">
            <div className="appbar-headline">
              <div>
                <h1 className="appbar-title">Couldn&apos;t load {APP_NAME}</h1>
              </div>
            </div>
          </header>
          <div className="stack">
            <p>Check your connection and try again.</p>
            <button type="button" className="btn wide big" onClick={() => reset()}>
              Retry
            </button>
          </div>
        </main>
      </body>
    </html>
  );
}
