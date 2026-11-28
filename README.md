# timesheet-sync

Fills the **Activities Performed** column of the Algorisys HRMS monthly timesheet from your Google Chat status messages (Status / BOD / NOON / EOD). No AI API key is needed: the agent in your editor (Claude Code, or Antigravity) writes the short activity lines, and a small script types them into HRMS.

## What you need
- Node.js 20 or newer
- Google Chrome
- Claude Code, or Antigravity

## How to use it
1. Clone this repo and open the folder in Claude Code (or Antigravity).
2. Type `/timesheet` and paste your Google Chat status messages.
3. The first time, a separate Chrome window opens on HRMS. Sign in with your company Google account there. The script waits up to 5 minutes, then finds your own timesheet page and remembers it.

Then it:
- installs what it needs (`npm install`) if they're missing,
- turns the messages into short activities for each day,
- saves them in `timesheets/<year>/<month>/`,
- fills HRMS, only boxes that are empty, and reloads the page to check they saved.

Client, project and in/out times are filled by HRMS itself. The tool only fills the Activities text. Pressing **Submit Timesheet for Approval** is left to you.

## Your files (not shared through git)
- `config.local.json` — your timesheet URL (found automatically), and optionally `chromePath`
- `timesheets/` — your saved activities and pasted chat
- `.chrome-profile/` — the separate Chrome window's saved login

## Commands for running the script by hand
```
node scripts/hrms.mjs open                 # open Chrome / log in
node scripts/hrms.mjs read --month 2026-11 # show what's in each day's Activities box
node scripts/hrms.mjs fill --month 2026-11 --dry-run
node scripts/hrms.mjs fill --month 2026-11 [--dates 2026-11-02,2026-11-03] [--overwrite]
node scripts/hrms.mjs inspect              # save the page structure to .debug/ if HRMS's layout changes
```
