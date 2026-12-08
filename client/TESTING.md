# Daybook app: Phase 3 tests

## On the computer (already run)

I served the app locally, then stopped the server and reloaded the page:

- [x] Saved 4 field notes, including one typed immediately after the previous save, and one starting with `=`.
- [x] In the close-the-day flow, I typed in B, then clicked Next immediately. The text was kept.
- [x] Section C was saved. The G question was swapped with **Another question**. **File this day** marked the entry `full`.
- [x] With the server stopped, the app still loaded and showed all the notes and the entry. The status pill read "5 unsynced".

To run it yourself, start a local server:

```powershell
powershell -NoProfile -ExecutionPolicy Bypass -File daybook/tools/serve.ps1
```

Then open <http://localhost:8765/>.

## On the iPhone: airplane-mode test

The iPhone can't reach your computer's local server, so this test needs the app hosted on GitHub Pages first.

1. On Wi-Fi, open <https://mdfleming3.github.io/daybook/> in **Safari**. Tap **Share**, then **Add to Home Screen**, then **Add**.
2. Open Daybook **from the new icon**. Wait a few seconds so it can store itself for offline use.
3. Turn on **Airplane mode**, and make sure Wi-Fi is off too.
4. Save **3 field notes**. Dictate one of them: tap the mic on the keyboard.
5. Tap **3-minute entry** (or **Close the day**), write a few sentences, and save.
6. Close the app completely: swipe up from the bottom, then swipe Daybook away.
7. Open Daybook from the icon again, still in airplane mode.
8. ✅ Pass if the 3 notes are under Today's notes, the home screen shows the entry ("Short entry · N words" or "Written · N words"), and the pill shows **4 unsynced**.

Optional checks:

- **Pin:** in airplane mode, tap **📍 here** before saving a note. It may say "locating…" for up to a minute before a fix arrives. The note saves immediately either way, and its coordinates are added when the fix comes in.
- **Backup:** go to **Settings > Export local backup**. The share sheet opens, and you can save the file to Files.
