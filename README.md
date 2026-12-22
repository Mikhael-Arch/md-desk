# MD Desk

A private, phone-first web app for an executive (the "MD") and their assistants (the "EAs").
The EA prepares a short daily plan; the MD reads it on their phone, answers each decision with one tap
(**Approve**, **Discuss** or **Delegate**), and every answer turns into a tracked follow-up.

It runs on free plans: **Vercel** for hosting and **Supabase** for the database. An optional helper turns
voice notes into text on the EA's own computer.

<p>
  <img src="docs/screenshots/md-today-light.png" alt="The MD's daily plan, light appearance" width="260">
  <img src="docs/screenshots/ea-today-night.png" alt="The EA's Today screen, night appearance" width="260">
  <img src="docs/screenshots/ea-followups-light.png" alt="Follow-ups with owners and due dates" width="260">
</p>

## Features

**For the EA**
- **Today:** write the day's plan (meetings with times and places, decisions needed, FYIs, a note), carry over yesterday's open decisions, and send it, now or automatically at a set time. Plan tomorrow the night before.
- **Follow-ups:** owners, due dates and times, priorities, one-tap Done, overdue badge, filters, paged lists.
- **Decisions** log, **Inbox** for voice-note transcripts (tap a sentence to turn it into an item), **History**, **Weekly view** and an **end-of-day summary**.
- **Remind MD:** a polite push to the MD's phone about one item, with a gap between reminders.
- **Manage access** (lead EA): passcodes, signed-in devices, sign-in activity, a second EA with limited rights, private calendar links, CSV backup and a **System status** page.

**For the MD**
- A greeting and today's plan, readable in under a minute: decisions first, meetings in time order, open follow-ups.
- Big buttons: Approve / Discuss (with a note) / Delegate (to a name). **Got it** and **Change time** on items they're reminded about.
- **Past days** (read-only, searchable) and a one-screen **Help** page.

**Everywhere**
- Installs on the home screen (iPhone and Android) and **works offline**: screens open without signal, changes wait on the phone and are sent exactly once when it reconnects, with clear handling when two people changed the same thing.
- **Push notifications** (Web Push) and **calendar links** (iCalendar feeds with reminders) for the phone's own calendar.
- **Live updates** between phones, light and night appearances, large tap targets, any time zone.

## Tech stack

Next.js 15 (App Router, server actions) · React 19 · TypeScript · plain CSS with design tokens ·
Supabase Postgres (used only from the server) · Web Push (`web-push`) · Vitest and Playwright tests ·
optional Python helper with [faster-whisper](https://github.com/SYSTRAN/faster-whisper) and [Ollama](https://ollama.com).

## Deploy it (free tier, about 30 minutes)

1. Create a Supabase project and run [`supabase/schema.sql`](supabase/schema.sql) in its SQL Editor.
2. Fork this repository and import it into Vercel, with the settings from [`.env.example`](.env.example), including a one-time `SETUP_TOKEN`.
3. Run [`supabase/cron.sql`](supabase/cron.sql) (with your address and `CRON_SECRET`) for the every-minute reminder check.
4. Open your site: the setup screen asks for the `SETUP_TOKEN`, then you create your own account and save your recovery code. Set the MD's passcode in **More › Manage access**, remove `SETUP_TOKEN` from Vercel, and install the app on both phones.

The full step-by-step guide is in **[docs/SETUP.md](docs/SETUP.md)**.

## Configuration

Secrets and a few options are environment variables; see [`.env.example`](.env.example). Your organisation's name and how the app addresses the MD (`Sir`, `Ma` or a name) are chosen on the setup screen. The options you're most likely to change:

| Name | Default | What it does |
|---|---|---|
| `NEXT_PUBLIC_APP_NAME` | `MD Desk` | The app's name (home screen, notifications, calendar). |
| `NEXT_PUBLIC_TIME_ZONE` | `Africa/Lagos` | The office's time zone (any IANA name; daylight saving is handled). |

## Guides

| Guide | For |
|---|---|
| [docs/SETUP.md](docs/SETUP.md) | Installing your own copy: Supabase, settings, running locally, Vercel, reminders, phones |
| [docs/PHONES.md](docs/PHONES.md) | Installing on phones, notifications, calendar links, the other EA, working offline |
| [docs/MAINTENANCE.md](docs/MAINTENANCE.md) | When something breaks, backups and restoring, upgrading, free-plan limits |
| [docs/CHECKLIST.md](docs/CHECKLIST.md) | A checklist to go through after deploying |
| [whisper-helper/README.md](whisper-helper/README.md) | The optional voice-note helper |
| [SECURITY.md](SECURITY.md) | How it's secured, and how to report a vulnerability |
| [CONTRIBUTING.md](CONTRIBUTING.md) | Running the tests, code style |

## Project map

```
app/ea/              EA screens: Today, follow-ups, decisions, inbox, more, access, status, history, week, backup
app/boss/            MD screens: today, item, past days, summary, help
app/api/             sync (offline outbox), push, calendar feeds, voice notes, cron, reminders, health, export
lib/                 sessions and passcodes, database access, dates and time zones, sync rules, push, calendar
components/          shared screen pieces (header, tabs, sheets, banners, forms, time picker)
public/              service worker and offline page
supabase/            schema.sql (new install), migrations/ (upgrades), cron.sql (reminder schedule)
tests/               unit tests (against a throw-away Postgres) and browser tests (phone sizes)
whisper-helper/      optional voice-note helper (Python)
```

## License

[MIT](LICENSE)
