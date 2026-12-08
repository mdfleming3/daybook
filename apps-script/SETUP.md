# Daybook: sheet and Apps Script setup (Phase 2)

Takes about 15 minutes. Do it on a computer, signed in to the Google account that should own the journal.

## 1. Create the sheet

1. Go to <https://sheets.new>.
2. Name it **Daybook** (click "Untitled spreadsheet" at the top left).

## 2. Add the script

1. In the sheet, choose **Extensions > Apps Script**. A new tab opens with a file called `Code.gs`.
2. Click **Untitled project** at the top and rename it **Daybook**.
3. Click the gear icon (**Project Settings**) on the left. Tick **Show "appsscript.json" manifest file in editor**.
4. Go back to the **Editor** (the `<>` icon). Then, for each file in this folder:
   - `appsscript.json`: open it in the editor and replace everything in it with the contents of this folder's `appsscript.json`.
   - `Config.gs`, `Store.gs`, `Sync.gs`, `Pulls.gs`, `Setup.gs`, `Tests.gs`: click **+ > Script**, type the name without `.gs`, and paste in the file's contents.
5. Delete `Code.gs` (click the ⋮ next to it, then **Delete**).
6. Press **Ctrl+S** to save.

The manifest also turns on the Tasks, Calendar, Gmail and Drive services. You don't need to add them by hand.

## 3. Run setup and grant access

1. At the top of the editor, choose `setupDaybook` in the function list and click **Run**.
2. Google asks for authorization. Click **Review permissions** and pick your account.
3. You'll see **"Google hasn't verified this app."** That's expected: it's your own script, and nobody else's code is involved. Click **Advanced**, then **Go to Daybook (unsafe)**.
4. Check the access list, then click **Allow**:

| Access requested | Why |
|---|---|
| See, edit… spreadsheets **this application has been installed in** | Only the Daybook sheet, not your other sheets |
| View your tasks | Completed tasks for section A |
| View your calendars | That day's events |
| View your email message **metadata** such as labels and headers | Sent-mail subjects and recipients. Google blocks this access level from reading message bodies |
| See, edit… **only the specific Google Drive files you use with this app** | The yearly archive folder that Daybook creates (Phase 6) |
| Connect to an external service | Optional Granola pull, and address lookups for location pins |
| Allow this application to run when you are not present | The nightly pull at 23:30 |
| Display and run third-party web content in prompts and sidebars | The Daybook menu dialogs |

When setup finishes, your sheet will have the tabs **Entries, FieldNotes, Context, Prompts, Profile, Conflicts, SyncLog, Meta**, and the nightly trigger will be installed.

## 4. Deploy the sync endpoint

1. In the editor, click **Deploy > New deployment**.
2. Click the gear next to "Select type" and choose **Web app**.
3. Fill in the form:
   - Description: `Daybook sync`
   - Execute as: **Me**
   - Who has access: **Anyone**. This is required so the app on your iPhone can reach the endpoint without a Google sign-in. Every request is still rejected unless it carries your secret token.
4. Click **Deploy**, then **Done**.

**After any future code change:** go to **Deploy > Manage deployments**, click the pencil icon, set Version to **New version**, and click **Deploy**. The URL stays the same. If you skip this, the app keeps using the old code.

## 5. Run the Phase 2 tests

1. Reload the sheet tab. A **Daybook** menu appears after a few seconds.
2. Choose **Daybook > Test: pull a date twice (no duplicates)** and enter a recent busy day, such as yesterday. It should say **PASS**, with the same row counts after run 1 and run 2. Then look at the **Context** tab to see the rows.
3. Choose **Daybook > Test: sync and conflict handling**. It should say **ALL PASS**. This test writes to the reserved date 1900-01-01 and deletes everything it created when it finishes.
4. Optional: open the web-app URL in a browser. It should show `{"ok":true,"app":"daybook",...}` and nothing else. No journal data is ever served without the token.

## 6. Optional settings

These live under **Project Settings > Script properties** in the editor. Click **Add script property** for each one you want.

| Property | Default | Meaning |
|---|---|---|
| `CALENDAR_IDS` | `primary` | Calendars to read, separated by commas. Find a calendar's ID in Google Calendar under the calendar's **Settings > Integrate calendar**. |
| `DAY_START_HOUR` | `4` | The hour when a new journal day begins (0–23). |
| `PULL_HOUR` / `PULL_MINUTE` | `23` / `30` | Time of the nightly pull. After changing these, choose **Daybook > Reinstall nightly trigger**. |
| `GRANOLA_API_KEY` | (none) | Only for Granola Business or Enterprise plans. Granola's API gives meeting titles and times only. |

Don't edit `DAYBOOK_TOKEN` or `DAYBOOK_REV` by hand. To replace the token, use **Daybook > Rotate token**.

## Security model

The script runs as you and writes only to this one sheet.

- **The token.** The web-app URL accepts anonymous requests, because Google sign-in from a home-screen web app doesn't work reliably on iOS. Every request must include a 64-character random token, which is stored in Script Properties and in each device's local storage. It is never in the source code or in a URL. The server compares it before doing anything, and a request without it gets only `unauthorized`.
- **What the token protects.** Anyone who has both the URL and the token can read and write the journal. If a device is lost, use **Rotate token**, then enter the new token on your other devices.
- **Gmail.** Gmail access is limited by Google itself to headers (subject and recipients). Message bodies are not readable.
- **No other servers.** Data travels only between your devices and Google, over HTTPS. No other server ever sees it.

## Notes and limits

- **Back-filling old days.** For days far in the past, the Gmail pull is slower, and it stops after checking 3,000 sent messages. This is because the metadata-only permission doesn't allow Gmail search.
- **Location names.** Address lookups use Apps Script's built-in Maps service, which has a daily quota far above what Daybook needs.
- **Late-night activity.** Each nightly run pulls today and yesterday again. Anything that happens after 23:30 (or before the 04:00 day start) is picked up the next night.
