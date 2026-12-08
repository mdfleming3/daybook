# Daybook

An offline-first daily journal written for future readers and archived to a Google Sheet that you own.

**App:** <https://mdfleming3.github.io/daybook/>. Open it in Safari on the iPhone, then use Share > Add to Home Screen.

Each push to `main` that touches `client/` republishes the app through GitHub Actions. When you change a file in `client/`, bump `VERSION` in `client/sw.js`; otherwise installed copies keep running the old version.

- `apps-script/`: the Google Apps Script bound to the sheet. It holds the sync endpoint, the nightly context pulls (Tasks, Calendar, Gmail metadata, location pins, optional Granola), and later the yearly archive export. Setup steps are in [apps-script/SETUP.md](apps-script/SETUP.md).
- `client/`: the installable web app (PWA) for iPhone and browsers, with plain HTML, CSS and JavaScript and no build step. It covers field notes, the close-the-day flow, the 3-minute entry, back-filling past days, and backup export and restore. It works fully offline. Tests are in [client/TESTING.md](client/TESTING.md).
- `tools/serve.ps1`: a local test server at http://localhost:8765/.

## Settings in use
- Time zone: America/Chicago
- A journal day starts at 04:00
- Nightly pull: 23:30
- Location pins: off by default (tap 📍 on a note to add one)
- Archive folder: `My Drive/Daybook Archive/`
