---
name: timesheet
description: Turn pasted Google Chat status messages (Status / BOD / NOON / EOD) into short daily "Activities Performed" and fill them into the Algorisys HRMS timesheet. Use when the user invokes /timesheet or pastes their Google Chat status messages for the timesheet.
---

# Timesheet sync

The user pastes their Google Chat project-group messages (copied straight from the chat). You:
1. turn them into short per-day activities,
2. save them in the month folder,
3. fill them into the HRMS timesheet with `scripts/hrms.mjs`,
4. report back.

Do all of it without stopping to ask, unless a rule below says to ask. No external AI API is used; you do the summarising yourself.

## 0. Setup check (every run, takes a second)

From the project root:
1. `node --version`. If Node is missing or older than v20, stop and ask the user to install Node.js LTS (v20 or newer) from nodejs.org. Still do steps 1–3 below, so the activities are saved.
2. Always run `npm install --no-fund --no-audit`. It takes about 2 seconds when nothing changed, and it brings dependencies up to date after a `git pull`. It installs only `playwright-core` (kept at the latest version) and downloads no browsers, because the script uses the installed Google Chrome.
3. Settings: `config.json` holds the shared defaults. Each person's own settings live in `config.local.json`, which git ignores. If that file or its `timesheetUrl` is missing, it's just a first run for this person. The script finds their timesheet link in the HRMS sidebar after they log in and saves it. If Chrome isn't found, ask for its path and put it in `config.local.json` as `"chromePath"`.

On a first run, the person must log in to HRMS once in the Chrome window the script opens (see the login check in step 4).

## 1. Parse the paste

**Message headers** look like `You, Nov 17, 6:21 PM` (optionally followed by `, Edited`). The header comes *before* the message it belongs to.
- Only messages headed `You, ...` count. Ignore other people's messages (e.g. `Roy Mulloor, ...`), including quoted blocks (`Quoted` … `End Quote press L to link back to original quote`), and messages that are only `@mentions`.
- Text before the first header belongs to the first header's date (the copy usually cuts off the first header). Mention this in the report.

**Resolve dates relative to today** (today = the day of the paste; use the current date from the environment):
- `Nov 17` → that date in the current year. If that would be in the future, use the previous year.
- Bare time (`9:50 AM`) → today.
- `Yesterday` → today − 1.
- Weekday name (`Mon`, `Tue`, … `Sun`) → the most recent such day *before* today, within the last 6 days.
- Dates written inside messages (`BOD | Date: 23-Nov-2026`, `05-11-2026` = dd-mm-yyyy) confirm the header date. If they disagree, trust the header and mention the mismatch.

## 2. Build activities for each day

Use all of that day's messages together: `Status:` / `=>` bullets, BOD, NOON, EOD. **EOD is the most complete**; the earlier ones fill in what EOD misses (e.g. a client meeting mentioned only at NOON).

**Keep** work that was actually done that day:
- "Against BOD" items that show real progress (implemented, tested, fixed, deployed, created, discussed, demonstrated, reviewed)
- `NW (New Work Completed)` items
- `=>` bullets in past tense ("tested…", "fixed…", "had meeting…", "given UAT demo…")
- In-progress work, phrased as "Worked on X" or "Developed X"

**Drop:**
- Plans and future items: `will…`, `Next steps`, `Tomorrow's Focus`, `RPL`, `CF`, `Planned Work` that was not reported as done, `Availability`
- Blockers (`BLK`), unless the activity was itself work (e.g. "Followed up with users for documents" is fine as one line)
- Statuses like `OnHold` / `DEF` / `BLK` with no work behind them
- Duplicate lines repeated across BOD/NOON/EOD

**Style** (the user wants short lines, not explanations):
- One line per activity, about 4–12 words, past tense, starting with a verb (Implemented / Tested / Fixed / Deployed / Discussed / Created / Updated / Planned / Worked on).
- Keep the specific names: entity (Glomore, Fintech, Cleantech), feature (PO-to-SO, Production Order, Issue Goods, Receipt Goods, ITR), PR numbers, and environment (UAT, staging, production, live).
- Leave out reasons, status codes (IP/CMP/BLK), "verified on staging", "notified users" and similar detail.
- Usually 1–5 lines a day. Merge closely related items (e.g. several small UAT fixes can share one line if there are more than 5 items).

Examples:
- `NW: Fix Glomore PO-to-SO Line Item Delivery Dates - Fixed live issue where PO-to-SO creation applied the same date…; verified on staging…and deployed to production` → `Fixed Glomore PO-to-SO line item delivery dates (live issue); deployed to production`
- `Code Review & Improvements (Claude Review) - CMP - Completed testing of PR #84 (323f22b) security hardening and bug fixes` → `Implemented & tested code review fixes - security hardening & bug fixes (PR #84)`
- `=> While testing production order script some dialogue box issues came, so fixed those issues` → `Fixed dialogue box issues in production order script`

## 3. Save

Folder per month: `timesheets/<YYYY>/<MM>-<MonthName>/` (e.g. `timesheets/2026/11-November/`). A paste that spans two months goes into both folders.

1. Save the raw paste as `raw/<today YYYY-MM-DD>.txt` in the month folder (append `-2`, `-3`… if that file exists).
2. Update `activities.json` (create it if missing):
   ```json
   { "month": "2026-11", "updatedAt": "YYYY-MM-DD",
     "days": { "2026-11-02": { "activities": ["...", "..."], "filledAt": "<set by the script>" } },
     "gaps": [ { "date": "2026-11-10", "note": "Tuesday - no status" } ] }
   ```
   Merge rules:
   - A day in the paste that is **not yet filled** (no `filledAt`) → replace its activities with the new ones.
   - A day that **is already filled** → keep it unchanged. Only regenerate and refill it (with `--overwrite --dates <day>`) if the user asks.
   - Days not in the paste → leave untouched.
   - Never write `filledAt` yourself; the script sets it after checking the save.
   - `gaps`: dates that have an HRMS row (attendance) but no status message. The fill script prints these as "HRMS rows with no activities yet". Update `gaps` from that output after filling, then re-render. Ask the user what they did on those days.
3. Run `node scripts/hrms.mjs render --month YYYY-MM` to regenerate `activities.md`.

## 4. Fill HRMS

Run from the project root.

**First, a quick login check** (the user can't see command output while it runs, so check before the long fill):

```
node scripts/hrms.mjs open --login-timeout 15
```

- `Ready: ...` → logged in. Go straight to the fill.
- `LOGIN_REQUIRED` → the HRMS Chrome window is open on the login page. **Write a message to the user first:** "Please sign in to HRMS with Google in the Chrome window that just opened — I'm waiting up to 5 minutes." Then run the fill. It keeps waiting for the login, then fills.
- `did not open its debugging port` → a Chrome window using `.chrome-profile` was opened without the debugging port (e.g. by hand). Ask the user to close that window, then rerun.

Then fill:

```
node scripts/hrms.mjs fill --month YYYY-MM --dates <comma-separated YYYY-MM-DD of the days just added/changed>
```

- The script opens (or reuses) a dedicated Chrome window with the profile in `.chrome-profile`, goes to the timesheet URL from `config.json`, finds each date's row, types into the "Activities" box and fires the change event (HRMS saves automatically). It then reloads the page to confirm each save and sets `filledAt`.
- Client, project, in-time and out-time are filled by HRMS itself. Never touch them.
- **Login:** if the script prints "Please log in", tell the user to finish the Google login in the Chrome window that opened. The script waits up to 5 minutes. Use a Bash timeout of at least 360000 ms for this command.
- By default it **won't overwrite** a box that already has different text (`HAS_OTHER_TEXT`). Show the user what's there and only rerun with `--overwrite --dates <day>` if they confirm.
- Status meanings: `FILLED` saved and confirmed · `ALREADY` same text was already there · `NO_ROW` the date has no timesheet row (no attendance or week off; tell the user) · `LOCKED` the box is read-only · `NOT_SAVED` the auto-save didn't stick (report it; try once more for those dates).
- Use `--dry-run` to preview without typing anything.
- If rows can't be found or the page layout seems to have changed, run `node scripts/hrms.mjs inspect`. It writes `.debug/inspect.json`, `.debug/page.html` and `.debug/page.png`. Fix the selectors in `scripts/hrms.mjs` (`tagRows` / `ensureMonth`).

## 5. Report

Keep it short:
- A table of date | activities (for the days in this paste)
- Fill results (counts, plus any `HAS_OTHER_TEXT`, `NO_ROW` or `NOT_SAVED` dates)
- Gaps (working days without a status), so the user can fill or mark leave
- Any date assumptions you made (cut-off first message, header/body date mismatch)
