# Setting up your own MD Desk

This guide takes you from nothing to a working copy on your phones, using only free plans.
Do the steps in order; each one says what to click. Allow about 30–45 minutes.

You need: a GitHub account, a computer with **Node.js 20.9 or newer** (`node -v`), and `openssl` (built into macOS and Linux; on Windows use Git Bash).

---

## 1. Create the database (Supabase)

1. Go to **supabase.com**, sign in and click **New project**.
2. Fill in:
   - **Name:** anything, e.g. `md-desk`.
   - **Database password:** click **Generate a password** and keep it somewhere private.
   - **Region:** the one closest to where the office is. Remember it: Vercel should run in the same area (step 5).
   - **Plan:** Free.
3. Wait about 2 minutes for the dashboard.
4. Open **SQL Editor › New query**, paste the **whole** of [`supabase/schema.sql`](../supabase/schema.sql) and click **Run**. You should see "Success. No rows returned".

   This one file creates everything: the tables, the database functions, **row-level security on every table** (with no policies, so the public "anon" key can read nothing) and the grants the server's `service_role` key needs. It is safe to run again. (The tests check that this file alone builds a complete database.)

5. In **Project Settings › API** (or **Data API** and **API Keys** on newer dashboards), note:
   - the **Project URL** (`https://xxxx.supabase.co`),
   - the **service_role** / **secret** key (server only, never share it),
   - the **anon** / **publishable** key (public by design; used only to hear live "something changed" signals).

## 2. Get the code

Fork this repository on GitHub (keep your fork private if you like), then on your computer:

```bash
git clone https://github.com/YOUR-NAME/md-desk.git
cd md-desk
npm ci
```

## 3. Settings

Copy the example file and fill it in:

```bash
cp .env.example .env.local
```

Every line in [`.env.example`](../.env.example) has a comment. In short:

| Name | What to put |
|---|---|
| `SUPABASE_URL`, `NEXT_PUBLIC_SUPABASE_URL` | The Project URL (both the same). |
| `SUPABASE_SERVICE_ROLE_KEY` | The service_role / secret key. |
| `NEXT_PUBLIC_SUPABASE_ANON_KEY` | The anon / publishable key. |
| `AUTH_SECRET`, `CRON_SECRET`, `INBOX_API_KEY`, `REALTIME_CHANNEL_SECRET` | Four **different** long random values. Make each with `openssl rand -hex 32`. |
| `SETUP_TOKEN` | The one-time **setup key**, another `openssl rand -hex 32` value. Only needed until you've set up your account (step 7); remove it afterwards. |
| `EA_EMERGENCY_PASSCODE` | Optional. An emergency way in as the lead EA for whoever runs the hosting: at least 16 characters, or leave it empty. |
| `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY`, `VAPID_SUBJECT` | Push notification keys: run `npm run vapid` and paste the two keys; the subject is `mailto:` and an address of yours. |
| `NEXT_PUBLIC_TIME_ZONE` | Your office's time zone, e.g. `Europe/London` (default `Africa/Lagos`). |
| `NEXT_PUBLIC_APP_NAME` | Optional: the app's name (default `MD Desk`). Your organisation's name and how to address the MD are chosen on the setup screen. |

A production server **refuses to start** if a required value is missing, still a placeholder, or too short, and the error says which one. There are no built-in defaults for any secret or passcode, and no passcode needs to go in a settings file: you create your own account on the setup screen (step 7).

> `.env.local` holds real secrets. It is git-ignored: never commit it, paste it into chats, or send it by email.

## 4. Run it on your computer

```bash
npm run dev
```

Open **http://localhost:3000**. The first time, it opens the **setup screen**: follow step 7 below with the `SETUP_TOKEN` from your `.env.local`. (This creates the account in whichever database `.env.local` points to: if you set up locally against your real Supabase project, the live site is then already set up too.) In development a missing setting is only a warning, so you can look around before everything is filled in.

Quick check: add a meeting and a decision on **Today**, tap **Send**, then open a private browser window, sign in as the MD (set the MD's passcode first in **More › Manage access**) and answer the decision.

## 5. Put it online (Vercel)

1. Push your fork to GitHub (without `.env.local`; `git status` must not list it).
2. Go to **vercel.com**, sign in with GitHub, **Add New… › Project**, and import your repository. Leave the framework as **Next.js**.
3. **Environment Variables:** add every line from your `.env.local`, **including `SETUP_TOKEN`**. (You can paste the whole file into the first Key box; Vercel splits it.)
4. **Region:** [`vercel.json`](../vercel.json) runs the app in London (`lhr1`). If your Supabase region is elsewhere, change `regions` to the Vercel region closest to it (for example `fra1` for Frankfurt, `iad1` for US East), so each database request stays short.
5. Click **Deploy**. Your app is at `https://your-project.vercel.app`; you can rename it under **Settings › Domains**.

After changing any environment variable in Vercel, **redeploy** (Deployments › ⋯ › Redeploy): changes only take effect in a new deployment.

### The daily job

Vercel's free plan runs one scheduled job a day: [`vercel.json`](../vercel.json) calls `/api/cron/daily` at **08:00 UTC** (Vercel sends your `CRON_SECRET` automatically). It reminds the lead EA if the day's plan hasn't been sent or follow-ups are overdue, tidies old records, keeps the free Supabase project awake, and runs the health checks.

Vercel's schedule is in **UTC**, not your time zone: 08:00 UTC is 09:00 in Lagos, 08:00 in London in winter (09:00 in summer) and 03:00 or 04:00 in New York. Change the hour in `vercel.json` to suit your office. On the free plan Vercel may run it at any minute within that hour.

## 6. The every-minute reminder check

Scheduled sending, the MD's morning reminder, "Remind MD" follow-ups and reminders at a changed time are sent by a small check that runs every minute. Vercel's free plan can't do that, so Supabase does it with its free **pg_cron** and **pg_net** extensions:

1. In Supabase, **Database › Extensions**: turn on **pg_cron** and **pg_net**.
2. Open [`supabase/cron.sql`](../supabase/cron.sql) and, **in the SQL Editor only** (don't save the edited file), replace `https://YOUR-APP.vercel.app` with your address and `YOUR_CRON_SECRET` with your `CRON_SECRET`. Run it.
3. After 2–3 minutes, in the app: **More › System status** shows "Reminder check (every minute): Last ran less than a minute ago".

If you change `CRON_SECRET` or the address later, run the file again with the new values; it replaces the old job.

## 7. First-time setup: create your account

A new site has no owner and no passcodes. The first time anyone opens it, every page goes to the **setup screen** (`/setup`), which only works with your `SETUP_TOKEN`. So a stranger who finds your new address before you do can't claim it.

1. **Generate the setup key:** `openssl rand -hex 32`, and put it in `SETUP_TOKEN` (step 3).
2. **Add it in Vercel** with the other settings, **before** the first deploy (step 5).
3. **Deploy**, then **open your site** (`https://your-project.vercel.app`) on the lead EA's phone. It opens the setup screen.
4. **Enter the setup key** (paste it from Vercel › Settings › Environment Variables › `SETUP_TOKEN`). Nothing else is shown until the key is right.
5. **Your organisation:** its name (optional; shown on the sign-in screen and in the calendar name) and how the app addresses the MD: **Sir**, **Ma** or **by name**.
6. **Create your account (lead EA):** your name and a passcode of at least 10 characters, typed twice. A few unrelated words work well ("mango river lantern"); obvious ones (`1234567890`, `password…`, your organisation's name) are refused.
7. **Save your recovery code.** It's shown **only once**: tap **Copy** and keep it in a password manager, or write it down and keep it somewhere other than your phone. If you ever forget your passcode, the sign-in screen's **Forgot passcode?** link takes this code and lets you set a new one. Tick "I've saved it somewhere safe" and tap **Finish setup**.
8. You're signed in on **Today**, with a short welcome checklist.
9. **Set the MD's passcode:** **More › Manage access** (type one, or generate three words or six digits) and send it with **Send via WhatsApp** or **Copy**.
10. **Remove `SETUP_TOKEN`** from Vercel (Settings › Environment Variables) and redeploy. After setup the key does nothing, even if it leaks, but there is no reason to keep it. **More › System status** reminds you while it's still set.

If the site says *"This site isn't set up yet. Add a SETUP_TOKEN in your hosting settings"*, the key is missing, still the placeholder, or shorter than 32 characters: add it in Vercel and redeploy. Once the site is set up, `/setup` is a plain "page not found", whatever key is given.

### Passcodes after setup

- **Lead EA:** change yours in **Manage access › Your passcode**; make a new recovery code there too (the old one stops working). Forgot it? **Forgot passcode?** on the sign-in screen, with your recovery code: every other device of yours is signed out, all of them are told, and you get a new recovery code (shown once).
- **MD:** set and change their passcode in **Manage access**. They don't have a recovery code: if they forget it, set a new one for them.
- **Second EA (optional):** add them in **Manage access › The other EA** and give them their own passcode. Same as the MD if they forget it.
- **Emergency passcode (optional):** `EA_EMERGENCY_PASSCODE` in Vercel always signs in as the lead EA, for whoever runs the hosting, e.g. if both the passcode and the recovery code are lost. At least 16 characters; leave it empty if you don't want it.

Passcodes aren't case-sensitive, and spaces count as hyphens. Each phone stays signed in for a year, and any phone can be signed out from Manage access.

## 8. Phones

Install the app on each phone's home screen and turn on notifications: see **[PHONES.md](PHONES.md)**, which also has a mock day to try everything, the message to send the MD, and calendar links.

## 9. Optional extras

- **Voice notes:** the helper in [`whisper-helper/`](../whisper-helper/README.md) turns audio files into text on the EA's computer and sends them to the Inbox.
- **Your own icons:** replace the PNGs in `public/` (or edit and run `node scripts/make-icons.mjs`).

## Upgrading later

Pull the new version and redeploy. If the release adds files in [`supabase/migrations/`](../supabase/migrations/), run the ones you haven't run yet in the SQL Editor, in number order (each is safe to run twice). **More › System status** says "Database setup: Up to date" when nothing is missing.
