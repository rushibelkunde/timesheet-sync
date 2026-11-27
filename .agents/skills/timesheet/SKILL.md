---
name: timesheet
description: Turn pasted Google Chat status messages (Status / BOD / NOON / EOD) into short daily "Activities Performed" and fill them into the Algorisys HRMS timesheet. Use when the user invokes /timesheet or pastes their Google Chat status messages for the timesheet.
---

# Timesheet sync (Antigravity entry point)

The full instructions are in `.claude/skills/timesheet/SKILL.md` in this workspace. That file is shared with Claude Code. **Read it now and follow it exactly.** Don't change that file unless the user asks.

Notes for Antigravity:
- Fill HRMS **only** through the terminal script `node scripts/hrms.mjs ...`, as that file describes. Don't use the built-in browser agent for HRMS. The script reuses the logged-in Chrome profile in `.chrome-profile`, so you never handle the Google login.
- `fill` can wait up to 5 minutes for the user to log in. Let it run to completion (don't cancel it early), and tell the user to sign in in the Chrome window when the quick login check reports `LOGIN_REQUIRED`.
- Run commands from the workspace root (`timesheet-sync`).
