# Watch Log

> This repository also holds **Cafe Duty**, a separate cafe cleaning roster app, in [`cafe/`](cafe/README.md).

A daily student discipline and attendance tracker for a single supervisor, built
to be used on a phone every morning and to hold up as evidence months later.

It is a plain static web app — no accounts, no server, no network calls. Data
lives in IndexedDB on the device and the only copy that leaves the phone is the
backup file you export yourself.

---

## Installing it on a phone

The app has to be served over HTTPS once (that is what lets it install and cache
itself). GitHub Pages does this for free:

1. Push this repository to GitHub.
2. In the repository, go to **Settings → Pages**.
3. Under **Build and deployment → Source**, choose **Deploy from a branch**.
4. Pick the branch that holds these files and folder **/ (root)**, then **Save**.
5. Wait a minute, then open the URL Pages shows you
   (`https://<user>.github.io/<repo>/`) in your phone's browser.

Then add it to the home screen:

- **Android / Chrome** — tap the ⋮ menu → **Add to Home screen** (or **Install
  app** if it offers that).
- **iPhone / Safari** — tap the Share button → **Add to Home Screen**. It has to
  be Safari; Chrome on iOS cannot install web apps.

It now has its own icon and opens full screen with no browser bars. After that
first load it works with no signal at all — the service worker keeps a copy of
the whole app on the device.

Any static host works just as well (Netlify, Cloudflare Pages, a school web
server). The only requirements are HTTPS and that the files keep their relative
layout.

### Important

- Install it **once**, from **one** URL, and always open it from the home screen
  icon. Browser storage is scoped per origin, so opening the same app from a
  different domain gives you a separate, empty database.
- Do not use a private/incognito window. That storage is thrown away when the
  window closes; the app warns you if it cannot open its database.

---

## Backing up

**Setup → Backup → Export everything to a file** writes one file,
`watchlog-backup-YYYY-MM-DD.json`, containing every checkpoint revision, every
incident revision, every note, every photo and your settings.

**Do it weekly**, and additionally:

- before you update your phone's OS,
- before you change or reset the phone,
- straight after any day whose records really matter (a major incident, an
  inspection, anything you expect to be asked about).

An export that stays on the same phone is not a backup. Move it off: email it to
yourself, put it in cloud storage, or copy it to a computer. The app warns you on
the Today screen once a week has passed since your last export.

**Restoring:** on the new phone, install the app, then **Setup → Backup → Import
a backup file** and pick the file. Import only adds records that are missing — it
never overwrites or deletes anything already there — so importing the same file
twice is harmless, and you can safely import an older backup on top of a newer
database without losing the newer entries.

---

## What the app guarantees

- **A permitted absence is not a fault.** Every attendance checkpoint has an
  **Excused** step at the end of its tap cycle, for a student who was late or
  away with a staff member's permission. It is recorded and counted (an "E"
  column in the week and month reports) but scores zero, so it can never raise
  a flag. Because an excused entry only holds up if you can say who authorised
  it, the row shows a **?** until you tap through and name the staff member.
- **A uniform violation says what was wrong.** Tapping a Uniform Check to
  Violation opens a row of options underneath — Name tag, Shoes, Slacks, Wrong
  colour, Other — and any number can apply. The week and month reports list
  which items keep recurring for each student.
- **Nothing logged is ever overwritten.** Every tap appends a new record. The
  "current" value of a checkpoint is simply its newest record; the earlier ones
  stay in the database with their own timestamps. Tap the ＋ / 📷 button on any
  checkpoint to read its full history, including who-changed-what-when.
- **Corrections are visible.** Editing an incident writes a new revision beside
  the old one. Voiding an incident stops it counting towards scores but keeps
  the record.
- **Removing a student archives them.** Their logged history stays in the
  database, in your backups, and on the day and period screens where they have
  records — marked "removed".
- **Retroactive entries record both dates**: the day they apply to, and the
  moment you actually typed them.
- **Photos are picked from the gallery.** The file input has no `capture`
  attribute, so it opens your photo library with the camera as one option among
  others — which is what you want when the timestamped photo already exists.
  Files under the size threshold (300 KB by default) are stored byte-for-byte as
  your camera app wrote them, so a burned-in timestamp and the EXIF data survive
  untouched. Larger ones are downscaled to a 1600px long edge, which keeps a
  timestamp strip readable, and re-encoded as JPEG.
- **Writes are confirmed, not assumed.** A tap paints immediately but stays
  dimmed until IndexedDB has actually committed. If a write fails you get a red
  error and the cell reverts — it never shows a status that was not saved.

## What it deliberately does not do

No accounts, no login, no server, no cloud sync, no notifications. Adding sync
would mean putting student discipline records on someone else's machine and
dealing with merge conflicts between devices; for a single supervisor on a single
phone, the export file is a safer and simpler answer.

---

## Scoring

Per student, over the last 7 or 30 days:

| counted | default weight |
| --- | --- |
| late | 1 |
| absent | 2 |
| uniform violation | 1 |
| minor incident | 2 |
| major incident | 4 |
| **excused** | **0 — counted and shown, never scored** |

Students are sorted worst score first, and flagged at or above a threshold you
set (default 3). Both the threshold and the weights are editable under **Setup →
Scoring**.

---

## Layout

```
index.html               shell
styles.css               all styling
manifest.webmanifest     PWA metadata (home-screen icon, standalone display)
sw.js                    service worker — precaches the app for offline use
js/model.js              checkpoints, statuses, dates, scoring — pure functions
js/db.js                 IndexedDB, append-only event log
js/photos.js             gallery intake and compression
js/backup.js             export / import
js/app.js                UI
icons/                   generated PNG icons
tools/make-icons.mjs     regenerates icons/ (Node, no dependencies)
tools/e2e-test.mjs       browser regression suite (needs Playwright)
```

No build step, no bundler, no dependencies. Edit a file, reload, done.

**If you change any file in `sw.js`'s `SHELL` list, bump `VERSION` in `sw.js`** —
otherwise phones keep serving the cached old copy.

### Running the tests

```sh
npm i -D playwright && npx playwright install chromium
node tools/e2e-test.mjs
```

It drives a real Chromium at phone size through the whole app: status cycling,
revision retention, photo compression, retroactive logging, scoring, offline
operation, and a full export → wipe → import round trip.
