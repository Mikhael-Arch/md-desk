# Looking after MD Desk

Everything runs on free plans: **Vercel** (the website) and **Supabase** (the database). This page explains what to do when something goes wrong, the small monthly routine, and upgrading.

---

## If something breaks

Work through the section that matches what you see.

### "I can't sign in" (EA)

1. Check you're typing the right passcode. Passcodes are **not** case-sensitive, and spaces count as hyphens.
2. If it says **"Too many wrong passcodes"**, wait 15 minutes (or try from another network, such as switching between Wi-Fi and mobile data).
3. **Forgot your passcode?** Tap **Forgot passcode?** on the sign-in screen and enter your **recovery code** (from setup, or made in Manage access) with a new passcode. Your other devices are signed out, and you get a new recovery code: save it.
4. No recovery code either? Whoever runs the hosting can sign in with the **emergency passcode**, if one is set: Vercel › your project › **Settings › Environment Variables** › `EA_EMERGENCY_PASSCODE` (older sites: `EA_PASSCODE`). Then set a new passcode and make a new recovery code in **More › Manage access**.

### "The MD can't sign in" / a lost phone

1. **More › Manage access** › set a new passcode for the MD › **Send via WhatsApp**.
2. Lost phone: tap **Sign out all of the MD's devices** first, then set a new passcode.

### First stop: More › System status (lead EA)

It checks the database, whether every upgrade file has been run, notification keys, secrets, whether the MD's phone gets notifications, recent errors, the daily job and the every-minute reminder check, and lists recent problems (with passwords and keys removed). The same checks run every day; if one fails you get a "MD Desk needs attention" notification. From a computer you can also open `/api/health` with the header `Authorization: Bearer <CRON_SECRET>`.

### The page shows an error, or "Application error"

Phones now show a friendly "Something went wrong · Try again" screen, and the problem is listed in **More › System status**.

1. Go to **vercel.com** › your project › **Logs**. Errors show in red with the reason (for example `Database error while trying to …`).
2. If the reason mentions the database, see the next section.
3. If you recently changed an Environment Variable, redeploy: **Deployments** › **⋯** next to the latest one › **Redeploy**.

### Database problems / Supabase "paused"

Supabase's free plan **pauses a project after 7 days without use**. MD Desk's daily job touches the database every day, which normally keeps it awake. If it gets paused anyway (for example during a long holiday):

1. Go to **supabase.com** › your project. You'll see a **"Project is paused"** message.
2. Click **Restore project** (or **Resume**). Wait 2 to 3 minutes.
3. Open MD Desk again. Nothing is lost.

Other checks:
- **Table Editor** shows your data. If tables are missing, re-run `supabase/schema.sql` (SQL Editor › New query › paste › Run). It's safe to re-run.
- If a server setting is wrong (missing, placeholder or too short), the server refuses to start and **Vercel › Logs** names the setting.
- **Project Settings › Data API**: the URL must match `SUPABASE_URL` in Vercel.

### Notifications stopped

See **docs/PHONES.md › "If notifications don't arrive"**. The quickest test: **More › Send a test notification**.

### The daily reminder didn't come

1. Vercel › your project › **Settings › Cron Jobs**: `/api/cron/daily` should be listed and enabled.
2. `CRON_SECRET` must be set in Vercel's Environment Variables.
3. The time in `vercel.json` is **UTC**, and on the free plan Vercel runs it at some point within that hour, not on the minute.
4. It only notifies you if the brief isn't sent yet or something is overdue. On a good day it stays quiet.
5. You can click **Run** next to the cron job in Vercel to test it. It runs **once a day**: a second call on the same day does nothing (Vercel sometimes retries). To run it again anyway, call `/api/cron/daily?force=1` with the same header.
6. **More › System status** shows "Daily check: Last ran … hour(s) ago".

### Scheduled plans or reminders aren't sent

They depend on the every-minute check in Supabase (docs/SETUP.md, step 6). **More › System status › Reminder check** says when it last ran. If it hasn't run: check that pg_cron and pg_net are on, and run `supabase/cron.sql` again with the right address and `CRON_SECRET`.

### The voice-note helper isn't working

1. Is the window from `start.command` (or `start.bat`) still open? If not, start it again.
2. Read the last lines in that window. Each error explains itself; see `whisper-helper/README.md › If something goes wrong`.
3. To restart it: close the Terminal window and double-click `start.command`.
4. Check its connection: in Terminal, `cd` into `whisper-helper` and run `.venv/bin/python helper.py --check`.
5. No computer at hand? Use your messaging app's own transcription and the inbox's **Paste a transcript** instead.

### Working offline: changes stuck or "Not saved"

- **"3 changes waiting to send" doesn't go away** while the phone has signal: open MD Desk (on iPhone it only sends while it's open). If it still waits, the server may be having trouble: check **More › System status**. Changes keep trying on their own; nothing is lost.
- **"Not saved: …"**: the server refused that change (for example, the item was finished or removed). Read the reason, then **Retry** or **Discard**.
- **Someone says a change "disappeared"**: look at **More › Manage access › Changes and offline clashes**. Every clash and how it was settled is listed there.
- **After a new version is deployed**, phones show **New version available: Refresh**. Tapping Refresh is safe: waiting changes are kept and sent.
- Old "already applied" records (`processed_mutations`) are tidied by the daily check after 30 days.

### Upgrading to a new version

1. Pull the new version into your fork and push it; Vercel deploys automatically in about a minute. If a deploy fails, Vercel keeps the previous version running, so the app doesn't go down. Open the failed deployment in Vercel to see why.
2. If the release adds files to `supabase/migrations/`, run the ones you haven't run yet in the Supabase SQL Editor, in number order. Each is safe to run twice.
3. **More › System status** should say "Database setup: Up to date".
4. Phones show **New version available: Refresh**; tapping it is safe (waiting changes are kept).

**Developers upgrading Next.js:** `npm install` runs `scripts/fix-react-hydration.mjs`, which adds a small React fix (a screen could be redrawn with React error #418 when its code arrived late). Newer React includes this fix. If the script prints "0 file(s) fixed" after an upgrade, delete the script, its `postinstall` line in `package.json` and `tests/unit/react-fix.test.ts`. It also runs `scripts/fix-next-offline-refresh.mjs`: without it, losing the connection during a background refresh reloads the whole page, and a tap made at that moment is lost. If that script says it couldn't find the place to fix, `tests/unit/next-fix.test.ts` fails too: check whether the newer Next.js still reloads (the "losing the connection" test in `tests/e2e/offline.spec.ts`).

---

## Monthly backup (5 minutes, e.g. on the 1st)

1. On a computer, sign in to MD Desk as the lead EA.
2. **More › Backup**.
3. Tap each of the 9 files to download them (`tasks.csv`, `decisions.csv`, and so on).
4. Make a folder such as **MD Desk backups › 2027-01** (on your computer, a cloud drive or a USB stick) and move the files into it.

The files open in Excel, Numbers or Google Sheets. Passcodes, sign-in keys and calendar links are never included. Text that a spreadsheet could run as a formula (starting with `=`, `+`, `-` or `@`) is saved with a `'` in front, so opening a file is always safe.

> Supabase's free plan does not keep automatic backups you can restore, so these monthly files are your safety net.

### Restore drill (do it once, so you know it works)

Covered by the automated test `tests/unit/hardening.test.ts › restore drill`: download all files, wipe the data, restore, and every row comes back the same (restoring twice is also safe).

To restore for real (for example into a new Supabase project after an accident):

1. In the new (or existing) Supabase project, run `supabase/schema.sql` in the SQL Editor.
2. Put the month's 9 CSV files in one folder on your computer.
3. In Terminal, in the md-desk folder, **first a dry run** (shows what it would do, writes nothing):
   `node scripts/restore-backup.mjs "/path/to/MD Desk backups/2027-01"`
4. Then for real, with the project's URL and service key (Supabase › Project Settings › API; type them in the command, don't save them in a file):
   `SUPABASE_URL=https://xxxx.supabase.co SUPABASE_SERVICE_ROLE_KEY=... node scripts/restore-backup.mjs "/path/to/folder" --yes`
5. Afterwards: set new passcodes in Manage access (passcodes are never in backups), and send the MD and the other EA their calendar links again (More › Your calendar, Manage access).

Rows already in the database with the same id are updated, not duplicated. Anything added after the backup was taken is kept.

### Undo

Deleting a follow-up, decision, brief item or voice note shows **Undo** for 10 seconds (the person who deleted it, or the lead EA, can undo for 10 minutes). Deleted items are kept for 7 days, then cleared by the daily check.

---

## Speed and size with a year of data

Measured with a year of realistic test data (365 sent briefs, 2,920 items, 3,000 follow-ups, 1,500 decisions, 1,500 voice notes, 365 summaries):

- **Database size: about 14 MB a year**, so the free 500 MB lasts decades.
- Every screen loaded in **under 0.7 s** on a simulated slow phone connection ("Fast 3G": 150 ms delay, 1.6 Mbit/s). Lists are paged (30 days or 50 items at a time), so they stay fast as data grows.
- Each screen makes 3 to 8 small database requests. A hosted database adds roughly 0.1 to 0.3 s for each round of requests (less when Vercel and Supabase are in the same region), so expect about 0.5 to 1.5 s per screen in real life.
- Calendar links: each subscribed phone checks every 15 minutes, which is about 100 small requests per phone per day: well within the free plans.
- Vercel: about 1 to 3 MB of traffic per person per day; the free plan allows 100 GB a month.

---

## Free plan limits (you're far below all of them)

| Service | Limit | MD Desk's use |
|---|---|---|
| Supabase | 500 MB database, pauses after 7 days unused | A few MB per year; the daily job keeps it awake |
| Vercel Hobby | 100 GB bandwidth/month, 1 cron per day | Tiny |
| Web push | Free (Apple, Google and Mozilla services) | — |
| Voice-note helper | Free, on your own computer | — |

---
