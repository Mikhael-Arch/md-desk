# After deploying: checklist

Go through this once on the **live address**, with real phones, after following [SETUP.md](SETUP.md).
Everything here is also covered by the automated tests; this list checks your own deployment and phones.

## Setup
- [ ] Supabase project created; `supabase/schema.sql` run; **More › System status** shows "Database setup: Up to date"
- [ ] All settings from `.env.example` added in Vercel; the deployment starts (if not, Vercel › Logs names the missing setting)
- [ ] `vercel.json`: region close to your Supabase region; the daily job's hour suits your time zone (it's in UTC)
- [ ] `supabase/cron.sql` run with your address and `CRON_SECRET`; System status shows the reminder check ran a minute ago
- [ ] `.env.local` is not in your repository (`git status` and GitHub show no such file)

## Sign-in and access
- [ ] The setup screen asked for the `SETUP_TOKEN` first; the lead EA's account was created and the **recovery code saved** somewhere other than the phone
- [ ] `SETUP_TOKEN` removed from Vercel and redeployed; opening `/setup` now shows "Page not found"
- [ ] **Forgot passcode?** on the sign-in screen tried once with the recovery code (then save the new code it shows)
- [ ] The MD's passcode set and sent (**Send via WhatsApp** or **Copy**)
- [ ] **Signed-in devices** lists each phone; signing one out works
- [ ] Five wrong passcodes pause sign-in on that device for 15 minutes, and the lead EA is notified
- [ ] (Optional) The second EA added, signed in on their phone, with notifications on

## Phones and notifications
- [ ] The app installed on the home screen and signed in **inside** the installed app ([PHONES.md](PHONES.md))
- [ ] **More › Send a test notification** arrives
- [ ] The mock day in PHONES.md done with both roles
- [ ] The MD has it installed with notifications on

## Daily use
- [ ] Send a plan: the MD is notified, sees decisions first and meetings in time order
- [ ] Approve, Discuss (with a note) and Delegate (to a name, which becomes a follow-up)
- [ ] Schedule a plan for the next morning; it's sent at the set time
- [ ] **Remind MD** on a meeting; the MD taps **Got it** or **Change time**, and the EA sees it
- [ ] End-of-day summary prepared and sent

## Calendar links
- [ ] The MD's phone subscribed to their calendar link, with alerts kept (PHONES.md, section 6)
- [ ] A test meeting's reminder arrives; internal follow-ups don't appear on the MD's calendar
- [ ] **Reset** a calendar link and subscribe again

## Working offline
- [ ] The 10-minute offline test and the two-phone clash test in PHONES.md, section 7
- [ ] On iPhones, the app is opened from the Home Screen icon (Safari tabs lose saved data after 7 days unused)

## Looking after it
- [ ] [MAINTENANCE.md](MAINTENANCE.md) read once ("If something breaks")
- [ ] First monthly backup downloaded (**More › Backup**) and the restore drill read
- [ ] Passcodes, the recovery code, `EA_EMERGENCY_PASSCODE` (if set) and the Supabase database password kept somewhere private
- [ ] (Optional) The voice-note helper set up on the EA's computer ([whisper-helper/README.md](../whisper-helper/README.md))
