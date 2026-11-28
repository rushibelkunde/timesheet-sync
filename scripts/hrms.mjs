// HRMS timesheet automation.
//
// Drives a dedicated Chrome profile (.chrome-profile) over the DevTools protocol, so the
// Google login happens once by hand in a normal Chrome window and is then reused.
//
// Commands:
//   node scripts/hrms.mjs open                         launch Chrome, wait until the timesheet page is reachable (log in if asked)
//   node scripts/hrms.mjs inspect                      dump the timesheet page structure to .debug/ (for fixing selectors)
//   node scripts/hrms.mjs read   --month 2026-11       print what is currently in each day's "Activities" box
//   node scripts/hrms.mjs fill   --month 2026-11 [--dates 2026-11-02,2026-11-03] [--overwrite] [--dry-run]
//   node scripts/hrms.mjs render --month 2026-11       regenerate activities.md from activities.json

import { spawn } from 'node:child_process';
import fs from 'node:fs';
import os from 'node:os';
import path from 'node:path';
import { fileURLToPath } from 'node:url';

const ROOT = path.resolve(path.dirname(fileURLToPath(import.meta.url)), '..');

if (Number(process.versions.node.split('.')[0]) < 20) {
  console.error(`ERROR: Node.js ${process.versions.node} is too old. Install Node.js 20 or newer (LTS) from https://nodejs.org, then run "npm install".`);
  process.exit(1);
}

// Refuse to run with a playwright-core that differs from package-lock.json (e.g. old install after a git pull).
try {
  const lock = JSON.parse(fs.readFileSync(path.join(ROOT, 'package-lock.json'), 'utf8'));
  const want = lock.packages?.['node_modules/playwright-core']?.version;
  const have = JSON.parse(fs.readFileSync(path.join(ROOT, 'node_modules/playwright-core/package.json'), 'utf8')).version;
  if (want && have !== want) {
    console.error(`ERROR: playwright-core ${have} is installed but this project needs ${want}. Run "npm install" first.`);
    process.exit(1);
  }
} catch { /* not installed yet: handled by the import below */ }

let chromium;
try {
  ({ chromium } = await import('playwright-core'));
} catch {
  console.error('ERROR: dependencies not installed. Run "npm install" in the project folder first.');
  process.exit(1);
}

// config.json = shared defaults (committed). config.local.json = this person's settings (git-ignored, auto-created).
const LOCAL_CONFIG = path.join(ROOT, 'config.local.json');
const localConfig = fs.existsSync(LOCAL_CONFIG) ? JSON.parse(fs.readFileSync(LOCAL_CONFIG, 'utf8')) : {};
const config = { ...JSON.parse(fs.readFileSync(path.join(ROOT, 'config.json'), 'utf8')), ...localConfig };
const HRMS_HOST = new URL(config.hrmsUrl).host;

function saveLocalConfig(patch) {
  Object.assign(localConfig, patch);
  Object.assign(config, patch);
  fs.writeFileSync(LOCAL_CONFIG, JSON.stringify(localConfig, null, 2) + '\n', 'utf8');
}

function chromePath() {
  if (config.chromePath) return config.chromePath;
  const candidates = {
    win32: [
      path.join(process.env.PROGRAMFILES || 'C:\\Program Files', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env['PROGRAMFILES(X86)'] || 'C:\\Program Files (x86)', 'Google\\Chrome\\Application\\chrome.exe'),
      path.join(process.env.LOCALAPPDATA || '', 'Google\\Chrome\\Application\\chrome.exe'),
    ],
    darwin: ['/Applications/Google Chrome.app/Contents/MacOS/Google Chrome',
      path.join(os.homedir(), 'Applications/Google Chrome.app/Contents/MacOS/Google Chrome')],
    linux: ['/usr/bin/google-chrome', '/usr/bin/google-chrome-stable', '/usr/bin/chromium', '/usr/bin/chromium-browser'],
  }[process.platform] || [];
  const found = candidates.find((p) => p && fs.existsSync(p));
  if (!found) throw new Error('Google Chrome not found. Install it, or set "chromePath" in config.local.json.');
  return found;
}

const startUrl = () => config.timesheetUrl || `${config.hrmsUrl}/dashboard`;
const MONTHS = ['January', 'February', 'March', 'April', 'May', 'June', 'July',
  'August', 'September', 'October', 'November', 'December'];
const WEEKDAYS = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const sleep = (ms) => new Promise((r) => setTimeout(r, ms));

// ---------- args / data files ----------

function parseArgs(argv) {
  const args = { _: [] };
  for (let i = 0; i < argv.length; i++) {
    const a = argv[i];
    if (a.startsWith('--')) {
      const key = a.slice(2);
      const next = argv[i + 1];
      if (next === undefined || next.startsWith('--')) args[key] = true;
      else { args[key] = next; i++; }
    } else args._.push(a);
  }
  return args;
}

function parseMonth(value) {
  const now = new Date();
  const m = /^(\d{4})-(\d{2})$/.exec(value || '');
  if (value && !m) throw new Error(`--month must look like 2026-11, got "${value}"`);
  return m ? { year: +m[1], month: +m[2] } : { year: now.getFullYear(), month: now.getMonth() + 1 };
}

function monthDir({ year, month }) {
  return path.join(ROOT, 'timesheets', String(year), `${String(month).padStart(2, '0')}-${MONTHS[month - 1]}`);
}

function loadMonth(ym) {
  const file = path.join(monthDir(ym), 'activities.json');
  if (!fs.existsSync(file)) throw new Error(`No activities file for ${ym.year}-${ym.month}: ${file}`);
  return { file, data: JSON.parse(fs.readFileSync(file, 'utf8')) };
}

function saveMonth(file, data) {
  fs.writeFileSync(file, JSON.stringify(data, null, 2) + '\n', 'utf8');
}

const isoToDmy = (iso) => { const [y, m, d] = iso.split('-'); return `${d}/${m}/${y}`; };
const norm = (s) => (s || '').replace(/\r\n/g, '\n').split('\n').map((l) => l.trim()).filter(Boolean).join('\n');

function activitiesText(activities) {
  return activities.map((a) => `${config.activityPrefix}${a}`).join(config.activityJoiner);
}

function render(ym) {
  const { file, data } = loadMonth(ym);
  const lines = [`# Timesheet activities — ${MONTHS[ym.month - 1]} ${ym.year}`, ''];
  lines.push('| Date | Day | Activities | Filled in HRMS |', '|---|---|---|---|');
  for (const date of Object.keys(data.days).sort()) {
    const day = data.days[date];
    const wd = WEEKDAYS[new Date(`${date}T00:00:00`).getDay()];
    const acts = day.activities.map((a) => a.replace(/\|/g, '/')).join('<br>');
    lines.push(`| ${isoToDmy(date)} | ${wd} | ${acts} | ${day.filledAt ? day.filledAt.slice(0, 10) : '—'} |`);
  }
  if (data.gaps?.length) {
    lines.push('', '## Days with no status message', '');
    for (const g of data.gaps) lines.push(`- ${isoToDmy(g.date)} — ${g.note}`);
  }
  const out = path.join(path.dirname(file), 'activities.md');
  fs.writeFileSync(out, lines.join('\n') + '\n', 'utf8');
  return out;
}

// ---------- browser ----------

// Returns Chrome's version string if something is listening on the debugging port, else null.
async function probePort(endpoint) {
  try {
    const res = await fetch(`${endpoint}/json/version`, { signal: AbortSignal.timeout(2000) });
    return (await res.json()).Browser || 'unknown';
  } catch { return null; }
}

async function attach(endpoint, browserVersion) {
  try {
    return await chromium.connectOverCDP(endpoint, { timeout: 15000 });
  } catch (err) {
    throw new Error(`Chrome (${browserVersion}) is running on port ${config.debugPort}, but Playwright could not connect to it: `
      + `${err.message.split('\n')[0]}\nRun "npm install" to make sure the latest playwright-core is installed, then retry.`);
  }
}

async function connect() {
  const endpoint = `http://127.0.0.1:${config.debugPort}`;
  const running = await probePort(endpoint);
  if (running) return attach(endpoint, running);

  const exe = chromePath();
  console.log(`Starting Chrome (${exe}) with the timesheet profile...`);
  let launchError = null;
  const child = spawn(exe, [
    `--remote-debugging-port=${config.debugPort}`,
    `--user-data-dir=${path.join(ROOT, config.profileDir)}`,
    '--no-first-run',
    '--no-default-browser-check',
    startUrl(),
  ], { detached: true, stdio: 'ignore' });
  child.on('error', (err) => { launchError = err; });
  child.unref();

  for (let i = 0; i < 30; i++) {
    await sleep(1000);
    if (launchError) {
      throw new Error(`Could not start Chrome at "${exe}": ${launchError.message}. Set the right "chromePath" in config.local.json.`);
    }
    const version = await probePort(endpoint);
    if (version) return attach(endpoint, version);
  }
  throw new Error(`Chrome started but its debugging port ${config.debugPort} never opened. Usually a Chrome window using `
    + `.chrome-profile is already open (e.g. opened by hand); close it and retry. If port ${config.debugPort} is used by `
    + `another app, set a different "debugPort" in config.local.json.`);
}

async function timesheetPage(browser) {
  const context = browser.contexts()[0] ?? await browser.newContext();
  const pages = context.pages();
  const page = pages.find((p) => p.url().includes('/timesheet'))
    ?? pages.find((p) => p.url().includes(HRMS_HOST))
    ?? pages[0]
    ?? await context.newPage();
  await page.bringToFront();

  const timeoutSec = Number(args['login-timeout'] ?? config.loginTimeoutSec);
  const deadline = Date.now() + timeoutSec * 1000;
  let toldUser = false;
  while (Date.now() < deadline) {
    const url = page.url();
    const onHrms = url.includes(HRMS_HOST);
    const loginForm = onHrms && await page.locator('input[placeholder*="email" i]').count().catch(() => 0);

    if (onHrms && !loginForm) {
      if (!config.timesheetUrl) {
        // First run for this person: take their own timesheet link from the sidebar and remember it.
        const href = await page.locator('a[href^="/timesheet/"]').first()
          .getAttribute('href', { timeout: 8000 }).catch(() => null);
        if (!href) { await sleep(2000); continue; }
        saveLocalConfig({ timesheetUrl: new URL(href, config.hrmsUrl).href });
        console.log(`Found your timesheet: ${config.timesheetUrl} (saved to config.local.json)`);
      }
      if (!url.includes('/timesheet')) {
        await page.goto(config.timesheetUrl, { waitUntil: 'domcontentloaded' }).catch(() => {});
      }
      const ready = await page.locator('textarea').first()
        .waitFor({ state: 'attached', timeout: 8000 }).then(() => true).catch(() => false);
      if (ready && page.url().includes('/timesheet')) return page;
    } else if (!onHrms && !url.includes('google.com')) {
      await page.goto(startUrl(), { waitUntil: 'domcontentloaded' }).catch(() => {});
    }

    if (!toldUser && (loginForm || url.includes('accounts.google.com'))) {
      console.log('>>> Please log in to HRMS (Google login) in the Chrome window that just opened.');
      console.log(`>>> Waiting up to ${timeoutSec}s...`);
      toldUser = true;
    }
    await sleep(2000);
  }
  throw new Error('LOGIN_REQUIRED: timesheet page not reachable within the wait time (not logged in?).');
}

async function ensureMonth(page, { year, month }) {
  // The page has a month <select> (options January..December, values 1..12) and a year <select> (2021..2030).
  const findPickers = () => page.evaluate(() => {
    const sels = [...document.querySelectorAll('select')];
    const texts = (s) => [...s.options].map((o) => o.text.trim());
    const mi = sels.findIndex((s) => texts(s).includes('January') && texts(s).includes('December'));
    const yi = sels.findIndex((s) => s.options.length > 0 && texts(s).every((t) => /^\d{4}$/.test(t)));
    return { mi, yi, month: mi >= 0 ? sels[mi].options[sels[mi].selectedIndex]?.text.trim() : null,
      year: yi >= 0 ? sels[yi].options[sels[yi].selectedIndex]?.text.trim() : null };
  });
  const want = { month: MONTHS[month - 1], year: String(year) };
  let p = await findPickers();
  if (p.mi < 0 || p.yi < 0) throw new Error('Could not find the month/year dropdowns. Run "inspect" and update ensureMonth().');
  if (p.month === want.month && p.year === want.year) return;

  const selects = page.locator('select');
  if (p.year !== want.year) await selects.nth(p.yi).selectOption({ label: want.year });
  if (p.month !== want.month) await selects.nth(p.mi).selectOption({ label: want.month });
  await sleep(3000);
  p = await findPickers();
  if (p.month !== want.month || p.year !== want.year) {
    throw new Error(`Timesheet is not showing ${want.month} ${want.year}. Switch the dropdowns in Chrome and rerun.`);
  }
}

// Tag every "Activities" textarea with the date (dd/mm/yyyy) of the row it belongs to.
async function tagRows(page) {
  return page.evaluate(() => {
    const re = /\b\d{2}\/\d{2}\/\d{4}\b/g;
    return [...document.querySelectorAll('textarea')].map((ta, index) => {
      ta.removeAttribute('data-ts-date');
      let el = ta.parentElement;
      let date = null;
      while (el && el !== document.body) {
        const found = new Set((el.innerText || '').match(re) || []);
        if (found.size === 1) { date = [...found][0]; break; }
        if (found.size > 1) break;
        el = el.parentElement;
      }
      if (date) ta.setAttribute('data-ts-date', date);
      return { index, date, value: ta.value, locked: ta.disabled || ta.readOnly, placeholder: ta.placeholder };
    });
  });
}

// ---------- commands ----------

async function cmdOpen() {
  const browser = await connect();
  const page = await timesheetPage(browser);
  console.log(`Ready: ${page.url()}`);
}

async function cmdInspect() {
  const browser = await connect();
  const page = await timesheetPage(browser);
  const dir = path.join(ROOT, '.debug');
  fs.mkdirSync(dir, { recursive: true });
  const info = await page.evaluate(() => {
    const ta = [...document.querySelectorAll('textarea')];
    const climb = (el, n) => { for (let i = 0; i < n && el.parentElement; i++) el = el.parentElement; return el; };
    return {
      url: location.href,
      heading: [...document.querySelectorAll('body *')].find((e) => /TIMESHEET FOR/i.test(e.textContent) && e.children.length === 0)?.textContent,
      selects: [...document.querySelectorAll('select')].map((s) => ({ name: s.name, value: s.value, options: [...s.options].map((o) => o.text).slice(0, 15) })),
      textareaCount: ta.length,
      sampleRows: ta.slice(0, 3).map((t) => climb(t, 6).outerHTML.slice(0, 6000)),
    };
  });
  info.rows = await tagRows(page);
  fs.writeFileSync(path.join(dir, 'inspect.json'), JSON.stringify(info, null, 2));
  fs.writeFileSync(path.join(dir, 'page.html'), await page.content());
  await page.screenshot({ path: path.join(dir, 'page.png'), fullPage: false });
  console.log(`url: ${info.url}\nheading: ${info.heading}\nselects: ${info.selects.length}\ntextareas: ${info.textareaCount}`);
  console.log(`rows mapped to a date: ${info.rows.filter((r) => r.date).length}/${info.rows.length}`);
  console.log(`Details written to ${dir}`);
}

async function cmdRead(args) {
  const ym = parseMonth(args.month);
  const browser = await connect();
  const page = await timesheetPage(browser);
  await ensureMonth(page, ym);
  for (const r of await tagRows(page)) {
    console.log(`${r.date ?? '??/??/????'}${r.locked ? ' [locked]' : ''}: ${norm(r.value).replace(/\n/g, ' | ') || '(empty)'}`);
  }
}

async function cmdFill(args) {
  const ym = parseMonth(args.month);
  const { file, data } = loadMonth(ym);
  const only = args.dates ? new Set(String(args.dates).split(',').map((s) => s.trim())) : null;
  const dates = Object.keys(data.days).sort().filter((d) => !only || only.has(d));
  const dryRun = !!args['dry-run'];
  const overwrite = !!args.overwrite;

  const browser = await connect();
  const page = await timesheetPage(browser);
  await ensureMonth(page, ym);

  const results = [];
  for (const iso of dates) {
    const dmy = isoToDmy(iso);
    const text = activitiesText(data.days[iso].activities);
    const row = (await tagRows(page)).find((r) => r.date === dmy);
    let status;
    if (!row) status = 'NO_ROW';
    else if (row.locked) status = 'LOCKED';
    else if (norm(row.value) === norm(text)) status = 'ALREADY';
    else if (norm(row.value) && !overwrite) status = 'HAS_OTHER_TEXT';
    else if (dryRun) status = 'WOULD_FILL';
    else {
      const ta = page.locator(`textarea[data-ts-date="${dmy}"]`).first();
      await ta.scrollIntoViewIfNeeded();
      await ta.click();
      await ta.fill(text);
      await ta.dispatchEvent('change');
      await ta.evaluate((el) => el.blur());
      await sleep(config.saveDelayMs);
      status = 'FILLED';
    }
    results.push({ date: iso, status, existing: row ? norm(row.value) : '' });
    console.log(`${dmy}  ${status}`);
  }

  if (!dryRun) {
    // Reload and confirm the auto-save actually persisted.
    await page.reload({ waitUntil: 'domcontentloaded' });
    await page.locator('textarea').first().waitFor({ state: 'attached', timeout: 20000 });
    await ensureMonth(page, ym);
    await sleep(1500);
    const after = await tagRows(page);
    for (const r of results.filter((x) => x.status === 'FILLED' || x.status === 'ALREADY')) {
      const now = after.find((a) => a.date === isoToDmy(r.date));
      if (now && norm(now.value) === norm(activitiesText(data.days[r.date].activities))) {
        data.days[r.date].filledAt = new Date().toISOString();
      } else if (r.status === 'FILLED') {
        r.status = 'NOT_SAVED';
        console.log(`${isoToDmy(r.date)}  NOT_SAVED (value missing after reload)`);
      }
    }
    saveMonth(file, data);
    render(ym);
  }

  const counts = results.reduce((acc, r) => ({ ...acc, [r.status]: (acc[r.status] || 0) + 1 }), {});
  console.log(`\nSUMMARY ${JSON.stringify(counts)}`);
  const known = new Set(Object.keys(data.days).map(isoToDmy));
  const missing = (await tagRows(page)).filter((r) => r.date && !known.has(r.date) && !norm(r.value)).map((r) => r.date);
  if (missing.length) console.log(`HRMS rows with no activities yet (no status found): ${[...new Set(missing)].join(', ')}`);
  const conflicts = results.filter((r) => r.status === 'HAS_OTHER_TEXT');
  for (const c of conflicts) console.log(`  ${isoToDmy(c.date)} already has: ${c.existing.replace(/\n/g, ' | ')}`);
}

// ---------- main ----------

const args = parseArgs(process.argv.slice(2));
const cmd = args._[0];
try {
  if (cmd === 'open') await cmdOpen();
  else if (cmd === 'inspect') await cmdInspect();
  else if (cmd === 'read') await cmdRead(args);
  else if (cmd === 'fill') await cmdFill(args);
  else if (cmd === 'render') console.log(`Wrote ${render(parseMonth(args.month))}`);
  else {
    console.log('Usage: node scripts/hrms.mjs <open|inspect|read|fill|render> [--month YYYY-MM] [--dates YYYY-MM-DD,...] [--overwrite] [--dry-run]');
    process.exitCode = 1;
  }
} catch (err) {
  console.error(`ERROR: ${err.message}`);
  process.exitCode = 1;
}
// Leave Chrome running (keeps the login); just drop the DevTools connection.
process.exit(process.exitCode ?? 0);
