# Contributing

Thank you for helping. Bug reports, fixes and small improvements are welcome; for a bigger change, please open an issue first so we can agree on the approach.

## Running it and the tests

```bash
npm ci
npx playwright install chromium   # once, for the browser tests
npm run dev                       # http://localhost:3000 (needs .env.local, see docs/SETUP.md)
npm test                          # unit tests
npm run test:e2e                  # browser tests at iPhone and Android sizes
npm run build                     # type check and production build
python -I whisper-helper/tests/test_helper.py   # voice-note helper
```

The tests never touch a real Supabase project. They start a throw-away Postgres on your computer (in `.testdb/`), load `supabase/schema.sql`, and put a small stand-in for Supabase's API in front of it. The browser tests build the app into `.next-e2e/` and run it with fake settings.

Tests never use the real date or time: they start at `TEST_START` (`tests/support/clock.mjs`), in the app, the browser and the test database. In a unit test, move the clock with `at(...)`; in a browser test, use `now()`, `todayLocal()` and `newPhone()` from `tests/e2e/fixtures.ts`.

Before opening a pull request, `npm run build`, `npm test` and `npm run test:e2e` must pass, with no build warnings.

## Code style

- TypeScript, Next.js App Router and server actions; plain CSS. No new UI libraries without discussing it first.
- **Every server action calls `requireRole(...)` first.** If you add one for the lead EA only, add it to `LEAD_ONLY` in `tests/unit/hardening.test.ts`, which calls every action as the wrong person.
- `lib/db.ts` (the service key) is server-only: never import it in a `"use client"` file.
- Saves go through `components/ActionForm.tsx` and return an `ActionResult`; deletes go through `lib/trash.ts` so Undo works. Edits send `version` (a clash is refused, never overwritten) and adds send `client_key` (double taps).
- Times are in the office's time zone through `lib/dates.ts`. Don't create `Intl.DateTimeFormat` objects inside loops.
- Colours, sizes and fonts are tokens in `app/theme.css`; `app/globals.css` uses only `var(--…)`. Tap targets are at least 44px. In a row with an icon, put the text in `IconText` or `Banner`.
- Lists stay paged; `tests/unit/perf.test.ts` loads a year of data and must stay under 2 seconds.
- The MD's screens (`app/boss/`) stay simple: big buttons, nothing EA-only, readable in under a minute.
- Write plain, short user-facing text and comments.

## Database changes

Add the change to `supabase/schema.sql` as re-runnable SQL (`create … if not exists`, `alter table … add column if not exists`), **and** as a new numbered file in `supabase/migrations/` for existing installs. Grant any new table or function to `service_role` (nothing is granted automatically) and turn on row-level security for new tables. `tests/unit/schema.test.ts` checks that `schema.sql` equals all the migrations run in order.
