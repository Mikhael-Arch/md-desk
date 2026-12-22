# Security

## Reporting a vulnerability

Please **don't open a public issue** for a security problem. Use GitHub's private reporting instead:
on this repository, open the **Security** tab and click **Report a vulnerability**. You'll get a reply there.

Include what you found, how to reproduce it, and what an attacker could do with it.

## How MD Desk is secured

The code is public, so nothing depends on keeping it secret: security comes from your own secrets and from checks on the server.

- **Secrets are required.** A production server refuses to start if `AUTH_SECRET`, `CRON_SECRET`, `INBOX_API_KEY` or `REALTIME_CHANNEL_SECRET` is missing, still a placeholder, or shorter than 32 characters. The code has no default secrets or passcodes, and no passcode has to be kept in a settings file.
- **First-time setup needs the setup key.** A new site has no owner. Until someone creates the lead EA's account on `/setup`, every page goes to `/setup`, and every API route and server action refuses with no data. `/setup` asks for `SETUP_TOKEN` (a random value of 32+ characters that only the person running the hosting has) before it shows anything else, compares it in constant time, and allows 5 tries per address per 15 minutes (30 for the whole site). Without the key, a stranger who finds a fresh site first can't claim it. Everything is created in **one database transaction**, and a one-row table with a fixed primary key makes a second claim impossible, even two at the same moment. Afterwards `/setup` is a plain 404 whatever key is given, and the key does nothing: **remove `SETUP_TOKEN` from your hosting settings after setup** (System status reminds you).
- **Recovery code** (lead EA only): 20 random characters (about 99 bits), shown once, stored only as a peppered scrypt hash. "Forgot passcode?" is rate-limited like setup, always does the same work whether or not the code is right, and says nothing about what was wrong. A reset replaces the code (one use only, enforced in the database), signs out every lead EA device, and notifies them. The MD and the co-EA have no recovery code: the lead EA resets theirs.
- **Passcodes** are stored only as salted **scrypt** hashes, with `AUTH_SECRET` mixed in (an HMAC "pepper"), so a copy of the database alone is not enough to guess them. Five wrong passcodes in a row from one address pause sign-in for 15 minutes; 30 failures from anywhere within 15 minutes pause sign-in for unknown addresses. The optional emergency passcode (`EA_EMERGENCY_PASSCODE`, 16+ characters, or the older `EA_PASSCODE`) is compared in constant time and never logged.
- **Sessions:** each device gets a random 256-bit token in an `httpOnly`, `SameSite=Lax` cookie (`Secure` in production). The database stores only its SHA-256 hash, so a database copy can't be used to sign in. Any device can be signed out from Manage access.
- **Every server action checks the role first**, and the tests call every action as the wrong person.
- **API secrets** (`CRON_SECRET`, `INBOX_API_KEY`) are compared in constant time.
- **Rate limits** are kept in the database (the app runs on serverless functions): sign-in, setup, "Forgot passcode?", the voice-note API, calendar feeds, "Remind MD" and saving a phone for notifications. Setup and "Forgot passcode?" refuse if the limit can't be checked. Only SHA-256 hashes of the keys (addresses, sessions) are stored.
- **Database:** the browser never talks to the database. The server uses the `service_role` key; **row-level security is on for every table with no policies**, so the public anon key can read and write nothing (a test fails if any table lacks it). Live updates carry no data, only "something changed" on a channel whose name includes `REALTIME_CHANNEL_SECRET`.
- **Headers on every response:** a Content-Security-Policy (this site, plus your Supabase project for live updates; no `eval` in production; no framing), `X-Frame-Options: DENY`, `X-Content-Type-Options: nosniff`, `Referrer-Policy: strict-origin-when-cross-origin`, `Strict-Transport-Security` and a `Permissions-Policy` that turns off the camera, microphone, location and similar.
  The policy allows inline scripts, because Next.js streams each page with small inline scripts. React escapes all text, no page puts user text into a script, and the tests check that text that looks like code is shown as text on every screen.
- **Errors:** the browser gets a plain message; details go to Vercel's logs and the lead EA's **System status**, with known secrets, tokens and calendar links removed first.
- **Calendar links** are long random tokens (256 bits), revocable with **Reset**. The MD's link contains only what the MD can see. Lookups are an exact match on a random value, so timing reveals nothing useful. Note that Vercel's own request logs include request paths, so anyone with access to your Vercel project can see calendar links.
- **Backups** (CSV) never include passcode or recovery code hashes, session tokens, push keys or calendar tokens. Cells that a spreadsheet could run as formulas are escaped.
- **Offline storage** on a phone holds only what that person can see, and no passcodes or anything usable to sign in.
- **Dependencies** are pinned to exact versions, with `package-lock.json` committed, and Dependabot checks them weekly. The GitHub Actions workflow is read-only, needs no secrets, and pins each action to a commit.

## Notes for anyone deploying it

- **Make strong, separate secrets**: `openssl rand -hex 32` for each of the four long secrets and the setup key. Never reuse one for another.
- **Add `SETUP_TOKEN` before the first deploy, set up your account straight away, then remove `SETUP_TOKEN`.** Keep your recovery code somewhere other than your phone.
- **Never commit `.env.local`** or paste it into chats, issues or emails. It is git-ignored; check `git status` before pushing.
- **If a secret leaks, rotate it**: make a new value, put it in Vercel, and redeploy.
  - `CRON_SECRET`: also run `supabase/cron.sql` again with the new value.
  - `INBOX_API_KEY`: also update the voice-note helper's `.env`.
  - `AUTH_SECRET`: every stored passcode and the recovery code stop working. Sign in with `EA_EMERGENCY_PASSCODE` (set one first if you have none) and set them again, and make a new recovery code.
  - `SUPABASE_SERVICE_ROLE_KEY`: roll it in Supabase (Project Settings › API Keys), then update Vercel.
  - `EA_EMERGENCY_PASSCODE` (or the older `EA_PASSCODE`): change or remove it in Vercel; sign out devices you don't recognise in Manage access.
  - `SETUP_TOKEN` after setup: nothing to do except remove it; it no longer works.
  - Your **recovery code**: make a new one in Manage access (the old one stops working).
- **A lost phone:** sign it out in **Manage access**. The next time it connects, it deletes what it saved and sends nothing it had queued.
- Keep `vercel.json`'s region near your Supabase region, and Supabase's database password somewhere private.

## Known issues

`npm audit` reports no known vulnerabilities at the time of release. Next.js 15 bundles an older PostCSS with published advisories; `package.json` overrides it to a fixed version. PostCSS only processes this project's own stylesheets at build time.
