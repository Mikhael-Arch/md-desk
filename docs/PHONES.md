# Phones and notifications

**Test everything on your own phone first. Only show the MD once your mock day works.**

Throughout this guide, `your-app.vercel.app` stands for your live address.

---

## 1. Install MD Desk on a phone's home screen

### iPhone (needs iOS 16.4 or newer for notifications)

1. Open **Safari** (it must be Safari) and go to `https://your-app.vercel.app`.
2. Tap the **Share** button (the square with an arrow pointing up) at the bottom.
3. Scroll down and tap **Add to Home Screen**, then tap **Add**.
4. Go to the home screen and open **MD Desk from the new icon**. From now on, always open it from the icon.
5. Sign in **inside the app**. (The home screen app keeps its own sign-in, separate from Safari, so signing in on Safari doesn't count.)
6. Tap **Turn on notifications**, then **Allow**.

Check the iOS version: **Settings › General › About › iOS Version**.

### Android (Chrome)

1. Open **Chrome** and go to `https://your-app.vercel.app`.
2. Tap the **⋮** menu (top right) › **Install app** (or **Add to Home screen** › **Install**).
3. Open MD Desk from the new icon and sign in.
4. Tap **Turn on notifications**, then **Allow**.

---

## 2. Your mock day (both roles on your own phone)

You need two separate "places" on your phone, one for each role:

- **iPhone:** EA in **Safari**, MD in the **home screen app** (they keep separate sign-ins). Or EA in Chrome and MD in Safari.
- **Android:** EA in the **installed app**, MD in a **Chrome Incognito tab** (notifications won't work there, so for the MD's notifications borrow a second phone if you can).

Sign in as the EA with your passcode. In **More › Manage access**, set an MD test passcode, then sign in as the MD in the other place.

### Mock day script

| Step | Where | What to do | What should happen |
|---|---|---|---|
| 1 | EA | Turn on notifications. **More › Send a test notification**. | A "MD Desk test" notification arrives. |
| 2 | MD | Turn on notifications. | — |
| 3 | EA | **Today**: tap **Carry over** if offered. Add: a 9:00 meeting, a 2pm meeting, two "Needs decision" items, and one FYI. Add a short note for the MD. | Items appear in order. |
| 4 | EA | Edit one item (fix a typo). | The change shows straight away. |
| 5 | EA | Go to **Inbox**, paste a sample message like *"Tell Chris to send the Central stock report by Friday. Book the 3pm with the bank."* Tap a sentence and turn it into a follow-up. | The follow-up form opens already filled in. |
| 6 | EA | Back on **Today**, tap **Send brief to MD**. | "Sent" label appears. |
| 7 | MD | — | Notification: "Today's plan is ready". Tap it and the MD screen opens. |
| 8 | MD | Decisions are at the top. Tap **Approve** on one. Tap **Delegate** on the other, choose a name, tap **Send**. | — |
| 9 | EA | — | Notifications: "MD approved…" and "MD delegated…". On **Follow-ups**, the delegated item is there with the owner. |
| 10 | EA | **Decisions**: log a decision from the "meeting", with "Also add as a follow-up". | Shows in Decisions and Follow-ups. |
| 11 | EA | **Follow-ups**: mark one Done. Tap the **Done** filter. | It moves to the Done list. |
| 12 | EA | **More › End-of-day summary**: tap **Prepare**, read it, tap **Send to MD**. | — |
| 13 | MD | — | Notification "End of day summary". Tapping it opens the summary page. |
| 14 | EA | **More › History**: open today's date. | Today's brief appears read-only. |

If all 14 steps work, you're ready to show the MD.

---

## 3. If notifications don't arrive

Work down this list. Stop when it starts working.

1. **Open the app from the home screen icon** (iPhone). In plain Safari, iPhones can't receive web notifications.
2. **Check the permission.**
   - iPhone: **Settings › Notifications › MD Desk** › Allow Notifications on.
   - Android: long-press the MD Desk icon › **App info › Notifications** › on.
3. **More › Send a test notification.** It tells you what went wrong:
   - *"aren't set up on the server"*: the VAPID keys are missing in Vercel. Add `NEXT_PUBLIC_VAPID_PUBLIC_KEY`, `VAPID_PRIVATE_KEY` and `VAPID_SUBJECT`, then **redeploy** (Deployments › ⋯ › Redeploy).
   - *"wasn't saved"*: tap the test again (it fixes itself).
   - *"refused it"*: the keys in Vercel don't match each other. Copy both from `.env.local` again, then redeploy.
4. **Check the database.** In Supabase, **Table Editor › push_subscriptions**. There should be a row with `role = boss` for the MD's phone and `role = ea` for yours. No row means the phone never finished turning notifications on, so repeat step 2.
5. **Focus mode / Do Not Disturb** on the phone silences notifications. Check it's off.
6. **Start fresh on that phone:** delete the home screen icon, add it again, sign in, and turn notifications on.
7. **Look at the logs:** Vercel › your project › **Logs**. Search for `Push failed`.

> After changing anything in Vercel's Environment Variables, you must **redeploy**, or the change does nothing.

---

## 4. Message to send the MD (only after your mock day works)

Before sending: set the MD's passcode in **More › Manage access** and use **Send via WhatsApp** for the passcode itself. Send the setup steps below as a separate message.

### For an iPhone

> Good morning, Sir. I've set up MD Desk, where you'll see each day's plan and can answer decisions with one tap. One-time setup, about 2 minutes:
>
> 1. Open this link in **Safari**: https://your-app.vercel.app
> 2. Tap the **Share** button (square with the arrow) › **Add to Home Screen** › **Add**.
> 3. Open **MD Desk** from your home screen and enter the passcode I've sent you. You'll only need to do this once.
> 4. Tap **Turn on notifications** › **Allow**.
>
> Every morning you'll get a notification when the plan is ready. For each decision, just tap **Approve**, **Discuss** or **Delegate**. Thank you, Sir.

### For an Android phone

> Good morning, Sir. I've set up MD Desk, where you'll see each day's plan and can answer decisions with one tap. One-time setup, about 2 minutes:
>
> 1. Open this link in **Chrome**: https://your-app.vercel.app
> 2. Tap the **⋮** menu (top right) › **Install app**.
> 3. Open **MD Desk** from your home screen and enter the passcode I've sent you. You'll only need to do this once.
> 4. Tap **Turn on notifications** › **Allow**.
>
> Every morning you'll get a notification when the plan is ready. For each decision, just tap **Approve**, **Discuss** or **Delegate**. Thank you, Sir.

If it's easier, offer to set it up in person in two minutes when the MD is in the office.

The messages say "Sir"; use whatever your MD prefers (the app's own greeting follows what you chose on the setup screen).

---

## 5. Adding the other EA (co-EA)

The second EA signs in with their own passcode. On screen they appear as "EA", with their name. You (the lead EA) stay in charge: only you can send the brief and the summary, and only you can open Manage access, Backup and System status.

### Setting them up (about 5 minutes)

1. On your phone: **More › Manage access › The other EA**. Type their name (e.g. "Chris Okafor") and tap **Add**.
2. Optional: under **Your name**, type your own name so they see "Added by Joy" instead of "Added by the lead EA".
3. Under their name, tap **Generate one for me**, then **Save**. Then tap **Send via WhatsApp** (or **Copy**) to send them the passcode together with the message below.
4. When they have signed in, their phone appears in the **Signed-in devices** list as "EA · Chris Okafor". **Sign out all their devices** and **Remove access** are in the same section.

### What they can and can't do

| They can | They can't |
|---|---|
| See today's brief and add meetings, decisions and FYIs | Send or re-send the brief, or send the summary |
| Edit or remove **their own** items until the brief is sent | Edit or remove items you or the MD added |
| Add items after sending. They go into the brief and you get a notification; you decide whether to re-send | Open Manage access, Backup or System status |
| See all open follow-ups, add new ones, change the status of any, and edit their own | See passcodes, devices or secrets |
| Log decisions (with "Also add as a follow-up") | |
| Use the Inbox | |
| See History, Past days and the weekly view (read-only) | |

You get a notification when they change something. If they make several changes within 5 minutes, they're grouped into one notification ("Chris made 3 changes"). Everything they do is listed in **Manage access › Changes by the other EA**. The MD never sees who added what.

They get notifications when you send the brief, when the MD answers a decision **they** added, and each morning at 9:00 for follow-ups whose owner is their name (full or first name) that are due today or overdue.

**Sending the brief is for the lead EA only**, on purpose. If the other EA needs to cover (for example while you're on leave), give them your passcode only in an emergency, and change it afterwards.

### Friendly message to send them

> Hi Chris, you now have access to MD Desk, the app we use to prepare Oga's daily brief.
>
> 1. Open this link on your phone: https://YOUR-APP.vercel.app
> 2. Type this passcode: **PASSCODE** (it isn't case-sensitive)
> 3. Add it to your home screen: on iPhone, tap Share › Add to Home Screen. On Android, tap ⋮ › Add to Home screen. Then open it from the home screen icon and tap **Turn on notifications** under More.
>
> You can add meetings, decisions and FYIs to today's brief, update follow-ups and log decisions. Anything you add shows "Added by Chris" for me. I'll send the brief to Oga each morning. Please don't share the passcode with anyone. If you lose your phone, tell me and I'll sign it out.

---

## 6. Calendar: meetings and follow-ups in the phone's own calendar

Each person has a **private calendar link**. Their phone's calendar app checks it by itself (on iPhone, about every 15 minutes) and shows reminders, even when MD Desk isn't open.

- **The MD's link** has meetings from briefs you have **sent** (14 days back to 60 days ahead) and open follow-ups that have a due date and **On MD's calendar** switched on. Done or deleted follow-ups disappear.
- **Your link** (More › Your calendar) has everything: meetings from briefs not sent yet, and internal follow-ups too. The other EA has their own link in the same place.
- Reminders: meetings 30 and 10 minutes before. Follow-ups with no time: 9:00 on the day and 18:00 the day before. Follow-ups with a due time: 30 and 10 minutes before. To change these, edit `lib/calendar-config.ts` (one place).
- **Anyone with a link can read that calendar.** If one is shared by mistake, use **Reset** (Manage access for the MD and the other EA; More for your own). The old link stops working at once, and the new one must be added again.

### iPhone (the MD)

1. On the MD's iPhone, open MD Desk and scroll to the bottom: **Add to my calendar**. (Or send it from Manage access › The MD's calendar link › **Send via WhatsApp**, then the MD taps the link.)
2. iPhone asks **Subscribe to "MD Desk"?** (the app's name, with the organisation's name in front if you set one) Tap **Subscribe**, then **View Events** or **Done**.
3. Three settings so reminders really arrive (do these together once):
   - **Settings › Calendar › Accounts › Subscribed Calendars › MD Desk**: turn **Remove Alerts OFF**. (If it's on, the iPhone deletes every reminder from the link.)
   - **Settings › Calendar › Accounts › Fetch New Data**: set **Fetch** to **Every 15 Minutes** (or Automatically). Then changes you make show up within about 15 minutes.
   - **Settings › Notifications › Calendar**: **Allow Notifications** on, and **Time Sensitive Notifications** on, so reminders come through during Focus / Do Not Disturb.
4. If the **Add to my calendar** button does nothing (some in-app browsers block `webcal:`): tap **Copy link**, then on the iPhone go to **Settings › Calendar › Accounts › Add Account › Other › Add Subscribed Calendar**, paste, tap **Next**, then **Save**. Remove Alerts must be OFF on that screen too.

**One-meeting files:** each meeting on the MD's screen has **＋ Add to calendar**, which adds just that meeting as a normal event. Use this only if the MD doesn't subscribe; otherwise the meeting would appear twice. These single copies don't update if you change the meeting later.

### Android

- **Google Calendar can only subscribe to a link from a computer**, not from the phone: open calendar.google.com › **Other calendars ＋ › From URL**, paste the link (the one starting `https://`, from **Copy link**) and **Add calendar**. It then shows on the phone after a sync. Downsides: Google only refreshes it every few hours to a day, and **it ignores the link's reminders**.
- **Better: ICSx⁵**, a small app that subscribes properly and keeps the reminders. It is **free on F-Droid** (f-droid.org); the Google Play version costs a little, so use F-Droid unless it's already installed. In ICSx⁵: **＋**, paste the `https://` link, set sync to **every 15 minutes**, and switch on "Keep alarms". The calendar then appears in the phone's normal calendar app.
- One-meeting files: tapping **＋ Add to calendar** opens the phone's calendar app to save it, on most phones.

### Real iPhone test script (about 20 minutes, with your own iPhone first)

1. Deploy the latest version.
2. On your iPhone, sign in as the MD (using the MD passcode on your phone for the test). Scroll down and tap **Add to my calendar** › **Subscribe**.
3. Settings: Remove Alerts **OFF**, Fetch New Data **Every 15 Minutes**, Calendar notifications **Time Sensitive ON** (steps above).
4. On your laptop, as the EA: add a **meeting** today starting **20 minutes from now**, place "Test room", length 30 min. Add a follow-up due **tomorrow** with no time, and another due **today** with a time **25 minutes from now**. Switch **On MD's calendar** off on a third follow-up. **Send** the brief.
5. On the iPhone: open Calendar, pull down to refresh (or wait up to 15 minutes). Check:
   - [ ] The meeting is at the right time, with "Test room" and the description link back to MD Desk.
   - [ ] Both follow-ups show; the internal one does **not**.
   - [ ] The 10-minute reminder for the meeting arrives (lock the phone and wait).
   - [ ] The timed follow-up's reminders arrive at 30 and 10 minutes before.
6. Change the meeting's time by 15 minutes and re-send. Within 15 minutes the iPhone shows the new time, **not a second copy**. The MD gets a notification saying "Changed: …".
7. Mark the first follow-up **Done**. It disappears from the calendar at the next refresh.
8. Tomorrow at 9:00 (and today at 18:00) the all-day follow-up's reminder arrives.
9. In Manage access, tap **Reset the MD's calendar link**. Within a refresh, the old subscribed calendar stops updating (iPhone keeps the old events but shows an error in the calendar's settings). Delete it, then subscribe to the new link.
10. Turn on **Do Not Disturb** and repeat step 5's reminder check: Time Sensitive reminders should still arrive.

## 7. Working without a connection

MD Desk keeps working when the phone has no signal, the way WhatsApp does.

- **Opening it:** every screen you've opened recently opens with no connection, showing what it had when you were last online. A grey bar at the top says **Offline: last updated 10:42 am**. Manage access, System status, Backup and the sign-in page need a connection: they say **Available when you're online**.
- **Making changes:** add, edit, tick Done, Approve, Remind MD, Change time… all work offline. Each change shows at once with a **clock** (waiting to send). When the phone is back online it's sent by itself, in the order it was made, and the clock turns into a **check** (saved). A bar at the top says **3 changes waiting to send**; tap it to see them.
- **If a change couldn't be saved**, it shows a **warning triangle** and **Not saved**, with **Retry** or **Discard**. Nothing is thrown away without asking.
- **If someone else changed the same thing meanwhile**, their change is kept and you're asked, e.g. **"The MD moved this to 2:45 pm while you were offline. Keep 2:45 pm / Use your 3:00 pm."** If you each changed *different* things (you the title, they the owner), both are kept. The MD's own answer (Approve / Discuss / Delegate) always wins over an EA clearing it.
- **Late messages:** a queued **Send brief** or **Remind MD** shows **Will send when you're back online.** A Remind MD that's more than 15 minutes late asks **"Still send it?"**, and isn't sent at all once the meeting has ended.
- **Signing out** needs a connection. If changes haven't been sent yet, it asks first: **"3 changes haven't been sent. Sign out anyway?"** Signing out removes everything MD Desk saved on the phone.
- **A lost phone:** sign it out in **Manage access**. The next time it connects, it deletes everything it saved and does **not** send its waiting changes.

### iPhone: add it to the Home Screen

Safari deletes a website's saved data if the site isn't opened for **7 days**. MD Desk opened from the **Home Screen icon** (section 1) is treated as an app and keeps its data. So on iPhones, always use the Home Screen icon, not a Safari tab. (Android Chrome keeps the data either way; MD Desk also asks the phone to keep it.)

### What the phone keeps

Only what that person can see: the MD's phone never holds the EAs' internal follow-ups, the inbox or unsent drafts. The last 30 days of Past days are kept; older days drop off by themselves, so it stays small (a few megabytes). No passcodes, and nothing a script could use to sign in, are stored. If the phone runs out of space, MD Desk drops the oldest saved days first, and a change it can't save on the phone is sent straight away instead.

### 10-minute offline test (your own phone first)

1. Deploy, open MD Desk from the Home Screen as the EA and visit Today, Follow-ups and Decisions once (online).
2. Turn on **Airplane mode**. Close MD Desk fully (swipe it away) and open it again: Today opens with the grey **Offline** bar.
3. Add a follow-up, tick **Done** on another, and change a meeting's time. Each shows a clock, and the bar says **3 changes waiting to send**.
4. Close and reopen MD Desk (still in Airplane mode): the 3 changes are still there.
5. Turn Airplane mode off and open MD Desk: within a few seconds the clocks turn into checks. Check on the laptop that all 3 changes are there, once each.

### Two-phone clash test (about 5 minutes)

1. Phone A (EA) and phone B (MD, or the other EA) both open the same meeting.
2. Phone A: Airplane mode on, **Change time** to 3:00 pm.
3. Phone B (online): **Change time** to 2:45 pm.
4. Phone A: Airplane mode off. It shows **"… moved this to 2:45 pm while you were offline. Keep 2:45 pm / Use your 3:00 pm."** Try both buttons; the meeting ends up at the time you picked.
5. On the laptop, **More › Manage access › Changes and offline clashes** lists the clash and how it was settled.
