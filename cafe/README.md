# Cafe Duty

A daily cafe cleaning roster for one supervisor on one phone. For each day you
pick the group on duty, put a name on every station for each of the 4 meals,
then after each meal mark who showed up and whether the job was done properly.
At the end of the month it gives you a report per student.

Same idea as Watch Log: no accounts, no server, works offline, data stays on the
phone, and you make backup files yourself.

## Open it on your phone

It lives in the `cafe/` folder of this repository. If GitHub Pages is already on
for Watch Log, the cafe app is at the same address with `cafe/` on the end:

`https://<user>.github.io/<repo>/cafe/`

Open that in Safari (iPhone) or Chrome (Android) and add it to the home screen.
Always open it from that icon.

If it opens as Watch Log the very first time, reload once. That is the old Watch
Log offline copy on your phone. It updates itself on that first visit.

## Daily use

1. **Today → Group on duty**: tap the group.
2. **1. Assign names**: tap each station place and pick a student. The picker
   shows, for each student, how many meals they already have today and how many
   times they did this station this month, so you can rotate fairly. Students
   who are free for this meal are listed at the bottom.
   If the same group worked before, you can copy their last roster and change it.
3. **Copy roster to send**: copies the whole day as text for the group chat.
4. **2. Check after meal**: for each student tap Present, Late, Absent or
   Excused, then Clean or Redo for the work. If someone was absent and another
   student did the job, tap **Who covered?** "Mark the other N as present" saves
   tapping when most people came.

## Stations (default, per meal)

| Station | People |
| --- | --- |
| Dishwashing | 3 |
| Serving (2 of them also clean the bain marie) | 3 |
| White sink | 3 |
| Sweep / mop hall | 2 |
| Group tables (Table 1 to 4) | 4 |
| Compost | 2 |
| **Total** | **17** |

Change any number per meal in **Setup** (for example a smaller tea break).
Changes apply to days you start from then on. Days already started keep their
own numbers, so old reports do not change.

## Monthly report

**Report** shows, per student: shifts scheduled, late, absent, excused, times
they covered for someone, redo jobs, places never checked, and show-up rate.
Tap a student for the dates, meals and stations. Save it as a CSV file to open in
Excel or Google Sheets.

How the numbers are counted:

- **Show-up rate** = (present + late) ÷ (present + late + absent). Excused and
  unchecked places are left out, so an unchecked place never counts as present
  and an excused one never counts as a miss.
- **Clean / Redo** goes to the student who actually did the job. If Ali was
  absent and Ben covered, Ben gets the redo, not Ali.
- A student who covers keeps their own station too (someone doing two jobs in one
  meal is allowed).

## Backups

Setup → Backup → **Save backup file** (or **Send backup to…** to email it or put
it in Drive). Do it weekly. The Today screen reminds you after 7 days.
Restoring only adds what is missing; when the same day is in both, the newer
edit wins. Nothing is ever deleted by a restore.

## Files

```
index.html  app.css  app.js   page, styling, screens
model.js                      stations, meals, report maths (no DOM)
db.js                         IndexedDB storage ('cafeduty' database)
sw.js                         offline copy; bump VERSION when any file changes
tools/e2e-test.mjs            browser test: node cafe/tools/e2e-test.mjs
tools/make-icons.mjs          regenerates icons/
```
