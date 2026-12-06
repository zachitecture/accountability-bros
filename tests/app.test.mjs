// Runs the built app in a real browser against the local stand-in for Supabase.
// Run with: npm run test:app   (screenshots land in tests/out)
import assert from 'node:assert/strict';
import { execSync, spawn } from 'node:child_process';
import { mkdirSync, readFileSync, writeFileSync } from 'node:fs';
import { createRequire } from 'node:module';
import { dirname, join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { startFakeSupabase } from './fake-supabase.mjs';
import { lit } from './harness.mjs';

const require = createRequire(import.meta.url);
const { chromium } = require('playwright');
const here = dirname(fileURLToPath(import.meta.url));
const root = join(here, '..');
const out = join(here, 'out');
mkdirSync(out, { recursive: true });
const SCALE = Number(process.env.SHOT_SCALE || 1);
const APP = 'http://127.0.0.1:4173';

const MON_10AM = '2026-11-08T23:00:00Z'; // Mon 9 Nov 10:00 am in Melbourne
const TUE_614PM = '2026-11-10T07:14:00Z'; // Tue 10 Nov 6:14 pm in Melbourne

const fake = await startFakeSupabase(54321);
await fake.setNow(MON_10AM);

execSync('npx vite build', { cwd: root, stdio: 'pipe', env: { ...process.env, VITE_SUPABASE_URL: fake.url, VITE_SUPABASE_KEY: 'test-key' } });
const preview = spawn('npx', ['vite', 'preview', '--port', '4173', '--host', '127.0.0.1', '--strictPort'], { cwd: root, stdio: 'pipe', detached: true });
let previewExit = null;
preview.on('exit', (code) => { previewExit = code; });
const stopPreview = () => { try { process.kill(-preview.pid); } catch { /* already gone */ } };
for (let i = 0; ; i += 1) {
  if (previewExit !== null) throw new Error('the preview server could not start (is port 4173 already in use?)');
  try { if ((await fetch(APP)).ok) break; } catch { /* not up yet */ }
  if (i > 100) { stopPreview(); throw new Error('the preview server did not start'); }
  await new Promise((r) => setTimeout(r, 200));
}

const browser = await chromium.launch();
const problems = [];
let step = 0;
async function newPage() {
  const ctx = await browser.newContext({ viewport: { width: 390, height: 844 }, deviceScaleFactor: SCALE, timezoneId: 'Australia/Melbourne', locale: 'en-AU' });
  const page = await ctx.newPage();
  // THEME_CSS=<file> previews a different palette without changing the app.
  if (process.env.THEME_CSS) {
    const css = readFileSync(process.env.THEME_CSS, 'utf8');
    await ctx.addInitScript((text) => {
      const add = () => { const el = document.createElement('style'); el.textContent = text; document.head.appendChild(el); };
      if (document.head) add(); else document.addEventListener('DOMContentLoaded', add);
    }, css);
  }
  page.on('console', (m) => { if (m.type() === 'error' && !/status of 40[0-9]/.test(m.text())) problems.push(`console: ${m.text()}`); });
  page.on('pageerror', (e) => problems.push(`page error: ${e.message}`));
  page.on('dialog', (d) => d.accept());
  return page;
}
async function shot(page, name) {
  step += 1;
  await page.waitForTimeout(250);
  // SHOT_VIEWPORT=1 takes just the top of the screen, as a phone shows it (used for the how-to guide).
  if (process.env.SHOT_VIEWPORT) await page.evaluate(() => window.scrollTo(0, 0));
  await page.screenshot({ path: join(out, `${String(step).padStart(2, '0')}-${name}.png`), fullPage: !process.env.SHOT_VIEWPORT });
}
const ok = (name) => console.log(`  ok  ${name}`);

// ---- seed data: the other 13 members, a month of history, and the ledger
const OTHERS = [
  // nickname, title, zone, joined, list position, goal, [declared, done] for 12 Oct, 19 Oct, 26 Oct, 2 Nov, then this week
  ['Gilly', 'President', 'Australia/Melbourne', '2026-10-01', 1, 'Gym', [[5, 5], [5, 5], [5, 5], [5, 5]], [5, 2]],
  ['Kip', '', 'Australia/Melbourne', '2026-10-01', 3, 'Run', [[4, 4], [4, 4], [4, 4], [4, 4]], [4, 1]],
  ['Baylen', '', 'Australia/Melbourne', '2026-10-01', 4, 'Gym', [[4, 4], [4, 4], [4, 4], [4, 4]], [4, 2]],
  ['Ojas', '', 'Australia/Melbourne', '2026-10-01', 5, 'Gym', [[3, 3], [3, 3], [3, 3], [3, 3]], [3, 1]],
  ['Dija', 'Treasurer', 'Europe/London', '2026-11-08', 6, 'Swim', [], [3, 0]],
  ['Vlad', 'Attorney General', 'Australia/Melbourne', '2026-10-01', 7, 'Gym', [[3, 3], [3, 3], [3, 3], [3, 3]], [3, 2]],
  ['Manny', 'Ombudsman', 'Australia/Melbourne', '2026-10-01', 8, 'Treadmill intervals', [[5, 0], [5, 5], [5, 5], [5, 5]], [5, 1]],
  ['Izak', '', 'Australia/Melbourne', '2026-10-01', 9, 'Gym', [[6, 6], [6, 6], [6, 3], [6, 6]], [6, 2]],
  ['Sauce', 'Opposition Leader', 'Australia/Melbourne', '2026-10-01', 10, 'Gym', [[4, 4], [4, 4], [4, 4], [4, 4]], [4, 1]],
  ['Dakey', '', 'Australia/Melbourne', '2026-10-01', 11, 'Run', [[3, 3], [3, 3], [3, 3], [3, 1]], [3, 0]],
  ['Joel', '', 'Australia/Melbourne', '2026-10-01', 12, 'Gym', [[3, 3], [3, 2], [3, 3], [3, 3]], [3, 1]],
  ['Rad', '', 'Australia/Melbourne', '2026-10-01', 13, 'Gym', [[4, 4], [4, 4], [4, 4], [4, 2]], [4, 1]],
  ['Slim', '', 'Australia/Melbourne', '2026-10-01', 14, 'Gym', [[5, 5], [5, 5], [5, 5], [5, 5]], [5, 2]],
];
const WEEKS = ['2026-10-12', '2026-10-19', '2026-10-26', '2026-11-02'];
const ids = {};

async function seedWeek(uid, week, activity, declared, done, when) {
  const g = await fake.db.query(`insert into public.goals (user_id, week_start, activity, category, target) values (${lit(uid)}, ${lit(week)}, ${lit(activity)}, 'physical', ${declared}) returning id`);
  for (let i = 0; i < done; i += 1) {
    await fake.db.exec(`insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, logged_at)
      values (${lit(uid)}, ${lit(g.rows[0].id)}, ${lit(week)}, ${lit(week)}::date + ${i % 7}, ${40 + i * 3}, ${lit(`${uid}/seed-${week}-${i}.jpg`)}, ${lit(when || `${week}T08:00:00Z`)}::timestamptz + interval '${i} hours')`);
  }
  return g.rows[0].id;
}

async function seed(khov) {
  await fake.db.exec(`update public.profiles set title = 'Vice President', sort_order = 2, joined_at = '2026-10-01' where id = ${lit(khov)}`);
  // Count rank hours from the start of the seeded history, so there is something to rank.
  await fake.db.exec(`update public.settings set rewards_start = '2026-10-12'`);
  // The seeded history starts in October: run it all under the Terms that took effect on 30 Nov.
  await fake.db.exec(`update public.settings set terms_start = '2026-10-05'`);
  for (const [i, n] of [7, 7, 6, 7].entries()) await seedWeek(khov, WEEKS[i], 'Gym', n, n);
  for (const [nick, title, tz, joined, order, activity, past, cur] of OTHERS) {
    const uid = await fake.newUser(`${nick.toLowerCase()}@example.com`);
    ids[nick] = uid;
    await fake.db.exec(`insert into public.profiles (id, nickname, title, timezone, sort_order, joined_at, is_admin, can_manage_kitty)
      values (${lit(uid)}, ${lit(nick)}, ${lit(title)}, ${lit(tz)}, ${order}, ${lit(joined)}, ${nick === 'Gilly'}, ${nick === 'Gilly' || nick === 'Dija'})`);
    for (const [w, [declared, done]] of past.entries()) await seedWeek(uid, WEEKS[w], activity, declared, done);
    await seedWeek(uid, '2026-11-09', activity, cur[0], cur[1], '2026-11-08T21:00:00Z');
  }
  await fake.db.exec(`
    insert into public.week_rulings (user_id, week_start, note) values (${lit(ids.Manny)}, '2026-10-12', 'Annual leave');
    insert into public.ledger (user_id, kind, week_start, amount, status, due_date, created_at) values (${lit(ids.Rad)}, 'forfeit', '2026-11-02', 70, 'owed', '2026-11-18', '2026-11-08T00:00:00Z');
    insert into public.ledger (user_id, kind, week_start, amount, status, paid_at, created_at) values (${lit(ids.Izak)}, 'forfeit', '2026-10-26', 70, 'paid', '2026-11-05T00:00:00Z', '2026-11-02T00:00:00Z');
    insert into public.ledger (user_id, kind, amount, note, status, paid_at, created_at) values (${lit(ids.Izak)}, 'fee', 15, 'Dispute handling fee', 'paid', '2026-11-05T00:00:00Z', '2026-11-03T00:00:00Z');
    insert into public.ledger (user_id, kind, week_start, amount, status, paid_at, created_at) values (${lit(ids.Joel)}, 'forfeit', '2026-10-19', 70, 'paid', '2026-10-28T00:00:00Z', '2026-10-26T00:00:00Z');
  `);
}

try {
  // A test photo, drawn in the browser.
  const scratch = await newPage();
  await scratch.goto(APP);
  const dataUrl = await scratch.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 1500; c.height = 2000;
    const x = c.getContext('2d');
    const g = x.createLinearGradient(0, 0, 1500, 2000);
    g.addColorStop(0, '#5b6c7d'); g.addColorStop(1, '#27313b');
    x.fillStyle = g; x.fillRect(0, 0, 1500, 2000);
    x.fillStyle = '#d9dee4'; x.font = 'bold 110px sans-serif'; x.textAlign = 'center';
    x.fillText('TEST PHOTO', 750, 900);
    x.font = '60px sans-serif'; x.fillText('(a gym selfie goes here)', 750, 1010);
    return c.toDataURL('image/jpeg', 0.9);
  });
  const photoPath = join(out, 'test-photo.jpg');
  writeFileSync(photoPath, Buffer.from(dataUrl.split(',')[1], 'base64'));
  const selfieUrl = await scratch.evaluate(() => {
    const c = document.createElement('canvas');
    c.width = 900; c.height = 1200;
    const x = c.getContext('2d');
    x.fillStyle = '#8a6f5c'; x.fillRect(0, 0, 900, 1200);
    x.fillStyle = '#e8c9a8'; x.beginPath(); x.arc(450, 520, 250, 0, Math.PI * 2); x.fill();
    x.fillStyle = '#2b2b2b'; x.beginPath(); x.arc(360, 470, 26, 0, Math.PI * 2); x.arc(540, 470, 26, 0, Math.PI * 2); x.fill();
    x.lineWidth = 22; x.strokeStyle = '#2b2b2b'; x.lineCap = 'round'; x.beginPath(); x.arc(450, 560, 110, 0.15 * Math.PI, 0.85 * Math.PI); x.stroke();
    x.fillStyle = '#fff'; x.font = 'bold 70px sans-serif'; x.textAlign = 'center'; x.fillText('TEST SELFIE', 450, 1020);
    return c.toDataURL('image/jpeg', 0.9);
  });
  const selfiePath = join(out, 'test-selfie.jpg');
  writeFileSync(selfiePath, Buffer.from(selfieUrl.split(',')[1], 'base64'));
  await scratch.context().close();

  // ---- Khov creates the first account and sets up the group
  const page = await newPage();
  await page.goto(APP);
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await shot(page, 'sign-in');
  await page.getByRole('button', { name: 'New here' }).click();
  await page.getByLabel('Email').fill('khov@example.com');
  await page.getByLabel('Password').fill('short');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByText('at least 8 characters').first().waitFor();
  await page.getByLabel('Password').fill('correct-horse');
  await page.getByRole('button', { name: 'Create account' }).click();
  await page.getByRole('heading', { name: 'Set up the group' }).waitFor();
  await page.getByLabel('Your name in the group').fill('Khov');
  await page.getByRole('button', { name: 'Create the group' }).click();
  await page.getByText('No goals declared this week').waitFor();
  ok('first account creates the group and lands on Log');

  const khov = (await fake.db.query(`select id from public.profiles where nickname = 'Khov'`)).rows[0].id;
  await seed(khov);

  // ---- Monday: declare the week
  await page.getByRole('link', { name: 'Declare this week' }).click();
  await page.getByRole('heading', { name: 'Declare your week' }).waitFor();
  await page.getByText('Locks Monday at 11:59 pm').waitFor();
  // Last week was a Full Week, so its goals were repeated; start this week from scratch instead.
  await page.getByText('Repeated from your last Full Week.', { exact: false }).first().waitFor();
  const clearRows = async () => { while (await page.locator('.goal-edit').count()) await page.locator('.goal-edit').first().getByRole('button', { name: /^Remove/ }).click(); };
  await clearRows();
  await page.getByRole('button', { name: 'Gym', exact: true }).click();
  for (let i = 0; i < 3; i += 1) await page.getByRole('button', { name: 'One more Gym' }).click();
  await page.getByRole('button', { name: 'Soccer training', exact: true }).click();
  await page.getByRole('button', { name: 'One more Soccer training' }).click();
  await page.getByRole('button', { name: 'Run', exact: true }).click();
  await page.getByText('7 goals', { exact: true }).waitFor();
  await page.getByText('In line with your recent weeks').waitFor();
  await page.getByRole('button', { name: 'Save 7 goals' }).click();
  await page.getByText('Saved.').waitFor();
  await shot(page, 'declare');
  ok('declare 4 gym, 2 soccer training, 1 run on Monday');

  // Under the minimum without a reason is refused.
  await page.getByRole('button', { name: 'Next week' }).click();
  await page.getByText('Locks Mon 16 Nov at 11:59 pm').waitFor();
  await page.getByText('If you log at least one session this week, they are repeated automatically').waitFor();
  await clearRows();
  await page.getByRole('button', { name: 'Walk', exact: true }).click();
  await page.getByRole('button', { name: 'Save 1 goal' }).click();
  await page.getByText('under the minimum of 3').waitFor();
  ok('a week under the minimum asks for a reason');

  // Two sessions already logged earlier in the week (Monday), straight into the database.
  const gs = (await fake.db.query(`select id, activity from public.goals where user_id = ${lit(khov)} and week_start = '2026-11-09'`)).rows;
  const gid = Object.fromEntries(gs.map((g) => [g.activity, g.id]));
  await fake.db.exec(`
    insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, logged_at) values
      (${lit(khov)}, ${lit(gid.Gym)}, '2026-11-09', '2026-11-09', 61, ${lit(`${khov}/seed-a.jpg`)}, '2026-11-09T07:30:00Z'),
      (${lit(khov)}, ${lit(gid['Soccer training'])}, '2026-11-09', '2026-11-09', 90, ${lit(`${khov}/seed-b.jpg`)}, '2026-11-09T09:00:00Z');
  `);

  // ---- a profile picture, which then appears on stamps
  await page.goto(`${APP}/#/more`);
  await page.getByText('Profile picture', { exact: true }).waitFor();
  await page.setInputFiles('input[aria-label="Choose a profile picture"]', selfiePath);
  await page.getByRole('button', { name: 'Change picture' }).waitFor();
  await page.waitForFunction(() => document.querySelector('.avatar img'));
  await shot(page, 'profile-picture');
  ok('profile picture: upload and show it');

  // ---- rewards: 4 completed weeks so far (12 Oct to 2 Nov) is Silver; Royal needs Gold
  await page.goto(`${APP}/#/rewards`);
  await page.getByRole('heading', { name: 'Your rank' }).waitFor();
  await page.getByText('4 points this season').waitFor();
  await page.getByText('3 more completed weeks to Gold').waitFor();
  assert.equal(await page.getByRole('button', { name: 'Royal bar, unlocks at Gold' }).isDisabled(), true);
  await page.getByRole('button', { name: 'Ocean bar', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="Ocean bar"]')?.getAttribute('aria-pressed') === 'true');
  await page.waitForFunction(() => document.querySelector('img.stamp-img'));
  await page.waitForTimeout(400);
  await shot(page, 'rewards-silver-start');
  ok('rewards: Silver from 4 completed weeks, Ocean chosen, Royal still locked');

  // ---- Tuesday 6:14 pm: goals are locked, log a gym session
  await fake.setNow(TUE_614PM);
  await page.goto(`${APP}/#/goals`);
  await page.reload();
  await page.getByText('If you log at least one session this week, they are repeated automatically').waitFor(); // next week: the last Full Week
  assert.equal(await page.locator('.goal-edit').count(), 1); // Gym x7, from the week of 2 Nov
  await shot(page, 'goals-next-week-carry');
  await page.getByRole('button', { name: 'This week' }).click();
  await page.getByText('Locked since Monday 11:59 pm').waitFor();
  await page.getByRole('button', { name: /Save/ }).waitFor({ state: 'detached' }); // next week's editor goes once this week loads
  assert.equal(await page.getByRole('button', { name: /Save/ }).count(), 0);
  await shot(page, 'goals-locked');
  // Swaps: only for an injury, asked for first (Clause 12).
  await page.getByRole('button', { name: 'Injured? Ask to swap' }).click();
  await page.getByLabel('What\'s the injury?').fill('Tweaked shoulder');
  await page.getByRole('button', { name: 'Swim', exact: true }).click();
  await shot(page, 'swap-request');
  await page.getByRole('button', { name: 'Ask the President or VP' }).click();
  await page.getByText('Sent. Wait for it to be approved').waitFor();
  await page.getByText('1 Gym → Swim').waitFor();
  await page.getByText('Injury: Tweaked shoulder').waitFor();
  await page.getByRole('button', { name: 'Cancel', exact: true }).click();
  await page.getByText('1 Gym → Swim').waitFor({ state: 'detached' });
  ok('after Monday the week is read-only; a swap is asked for, for an injury');

  await page.getByRole('link', { name: 'Log' }).click();
  await page.getByRole('heading', { name: 'Log activity' }).waitFor();
  await page.getByText('2 / 7').waitFor();
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByText('Enter how long it took.').waitFor();
  await page.getByLabel('Minutes').fill('52');
  await page.getByText('Over the 20 minute minimum for Physical').waitFor();
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByText('Add a proof photo first.').waitFor();
  await page.setInputFiles('input[aria-label="Take a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  await page.setInputFiles('input[aria-label="Take a selfie"]', selfiePath);
  await page.getByText('Selfie added').waitFor();
  // The selfie is mirrored to match the camera preview; Flip turns it back.
  // Compare the average colour of a block near the bottom-left with the same block read right to left.
  const blocks = (src) => page.evaluate(async (u) => {
    const i = await new Promise((res, rej) => { const im = new Image(); im.onload = () => res(im); im.onerror = rej; im.src = u; });
    const c = document.createElement('canvas'); c.width = i.naturalWidth; c.height = i.naturalHeight;
    const x = c.getContext('2d'); x.drawImage(i, 0, 0);
    const b = Math.round(c.width * 0.06);
    const mean = (left) => { const d = x.getImageData(left, Math.round(c.height * 0.82), b, b).data; let s = 0; for (let k = 0; k < d.length; k += 4) s += d[k] + d[k + 1] + d[k + 2]; return s / (d.length / 4); };
    const at = Math.round(c.width * 0.3);
    return { left: mean(at), right: mean(c.width - at - b) };
  }, src);
  const original = await blocks(`data:image/jpeg;base64,${readFileSync(selfiePath).toString('base64')}`);
  const mirrored = await blocks(await page.locator('img[alt="Your selfie"]').getAttribute('src'));
  const mirroredSrc = await page.locator('img[alt="Your selfie"]').getAttribute('src');
  await page.getByRole('button', { name: 'Flip', exact: true }).click();
  await page.waitForFunction((old) => document.querySelector('img[alt="Your selfie"]').src !== old, mirroredSrc);
  const flippedSrc = await page.locator('img[alt="Your selfie"]').getAttribute('src');
  const flipped = await blocks(flippedSrc);
  const info = JSON.stringify({ original, mirrored, flipped });
  assert.ok(Math.abs(original.left - original.right) > 25, `the test selfie should not be symmetric ${info}`);
  assert.ok(Math.abs(mirrored.left - original.right) < 25, `mirrored selfie reads right to left ${info}`);
  assert.ok(Math.abs(flipped.left - original.left) < 25, `Flip turns it back ${info}`);
  await page.getByRole('button', { name: 'Flip', exact: true }).click(); // back to mirrored, as the camera showed it
  await page.waitForFunction((old) => document.querySelector('img[alt="Your selfie"]').src !== old, flippedSrc);
  await page.getByLabel('Note (optional, only you see it)').fill('Bench 80 kg x 5');
  await shot(page, 'log');
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByRole('heading', { name: 'Your stamp' }).waitFor();
  await page.getByText('3 / 7').waitFor();
  await page.getByText('Time set by the app: Tue 10 Nov, 6:14 pm').waitFor();
  const size = await page.locator('img.stamp-img').evaluate(async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; });
  assert.deepEqual(size, [1080, 1440]);
  const stampUrl = await page.locator('img.stamp-img').getAttribute('src');
  const stampB64 = await page.evaluate(async (u) => {
    const buf = await (await fetch(u)).arrayBuffer();
    let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s);
  }, stampUrl);
  writeFileSync(join(out, 'stamp.jpg'), Buffer.from(stampB64, 'base64'));
  await shot(page, 'stamp');
  const stored = [...fake.files.values()][0];
  assert.ok(stored.length > 5000 && stored.length < 600000, `stored photo is ${stored.length} bytes`);
  assert.equal(stored.subarray(0, 2).toString('hex'), 'ffd8');
  ok(`log + stamp: 1080x1440 image, server time, tally 3/7, stored photo ${Math.round(stored.length / 1024)} KB`);

  // A second gym session the same day does not count (Clause 15(a)): it is kept as an extra.
  await page.getByRole('button', { name: 'Log another' }).click();
  await page.getByText('You\'ve already logged a Gym today', { exact: false }).waitFor();
  await page.getByText('Doesn\'t count: same activity twice in one Day (Clause 15(a)).').waitFor();
  await page.getByLabel('Hours').fill('0');
  await page.getByLabel('Minutes').fill('20');
  await page.getByText('Not over the 20 minute minimum').waitFor();
  await page.setInputFiles('input[aria-label="Take a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  await shot(page, 'log-second-same-day');
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByText('Doesn\'t count: same activity twice in one Day (Clause 15(a)). It\'s on your record as an extra', { exact: false }).waitFor();
  await page.getByText('3 / 7').first().waitFor();
  await shot(page, 'stamp-second-same-day');
  await page.getByRole('button', { name: /Undo this entry/ }).click();
  await page.getByRole('heading', { name: 'Log activity' }).waitFor();
  await page.getByText('3 / 7').waitFor();
  ok('a second gym the same day is only an extra, and undo removes it');

  // Hours and minutes: 1:30 is stored as 90 minutes and shown as "1 h 30 min".
  await page.getByRole('button', { name: /^Run/ }).click();
  await page.getByLabel('Hours').fill('01');
  await page.getByLabel('Minutes').fill('30');
  await page.getByText('1 h 30 min', { exact: true }).waitFor();
  await page.setInputFiles('input[aria-label="Take a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByRole('heading', { name: 'Your stamp' }).waitFor();
  assert.match(await page.locator('img.stamp-img').getAttribute('alt'), /Run, 1 h 30 min, 4 of 7/);
  const longest = (await fake.db.query(`select max(duration_min) as m from public.logs where user_id = ${lit(khov)} and week_start = '2026-11-09'`)).rows[0].m;
  assert.equal(longest, 90);
  await shot(page, 'stamp-hours');
  await page.getByRole('button', { name: /Undo this entry/ }).click();
  await page.getByRole('heading', { name: 'Log activity' }).waitFor();
  await page.getByText('3 / 7').waitFor();
  ok('hours and minutes: 01:30 logs 90 minutes');

  // An extra: not one of the goals. The tally stays at 3/7 and the stamp says EXTRA.
  await fake.setNow('2026-11-10T08:30:00Z'); // 7:30 pm
  await page.getByRole('button', { name: /^Something extra/ }).click();
  await page.getByRole('button', { name: 'Hike', exact: true }).click();
  assert.equal(await page.getByLabel('What did you do?').inputValue(), 'Hike');
  await page.getByLabel('Hours').fill('2');
  await page.getByLabel('Minutes').fill('0');
  await page.setInputFiles('input[aria-label="Take a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  await shot(page, 'log-extra');
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByRole('heading', { name: 'Your stamp' }).waitFor();
  await page.getByText('Extra activity', { exact: true }).waitFor();
  await page.getByText('An extra, so your weekly tally stays at 3 / 7').waitFor();
  assert.equal(await page.getByText('+1 point').count(), 0); // extras never earn points
  assert.match(await page.locator('img.stamp-img').getAttribute('alt'), /Khov, Hike, 2 h, extra/);
  const extraB64 = await page.evaluate(async () => {
    const buf = await (await fetch(document.querySelector('img.stamp-img').src)).arrayBuffer();
    let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s);
  });
  writeFileSync(join(out, 'stamp-extra.jpg'), Buffer.from(extraB64, 'base64'));
  await page.getByRole('button', { name: 'Log another' }).click();
  await page.getByText('3 / 7').waitFor();
  ok('extra: logged outside the goals, tally unchanged, stamp says EXTRA');

  // An earlier Day (Clause 14): Monday's run, logged on Tuesday evening. That is more than 24 hours
  // after finishing, so it is late proof and $10 goes in the Kitty (Clause 17(c)). It still counts.
  await page.getByRole('button', { name: 'Today', exact: true }).waitFor();
  assert.equal(await page.locator('.chips[aria-labelledby="day-label"] .chip').count(), 2); // Tue and Mon: nothing later, nothing from last week
  await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByText('Say what time you finished.').waitFor();
  await page.getByLabel('What time did you finish on Mon 9 Nov?').fill('07:00');
  // Gym was already logged on Monday, so a second one wouldn't count; the run is different.
  await page.getByText('You\'ve already logged a Gym on Mon 9 Nov', { exact: false }).waitFor();
  await page.getByRole('button', { name: /^Run/ }).click();
  await page.getByText('Late proof: $10 (Clause 17(c)).').waitFor();
  await page.getByLabel('Minutes').fill('35');
  await page.setInputFiles('input[aria-label="Choose a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  await shot(page, 'log-earlier-day');
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByRole('heading', { name: 'Your stamp' }).waitFor();
  await page.getByText('Done Mon 9 Nov, 7:00 am. Logged Tue 10 Nov, 7:30 pm', { exact: false }).waitFor();
  await page.getByText('Late proof: $10 goes in the Kitty', { exact: false }).waitFor();
  await page.getByText('4 / 7').first().waitFor();
  const lateB64 = await page.evaluate(async () => {
    const buf = await (await fetch(document.querySelector('img.stamp-img').src)).arrayBuffer();
    let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s);
  });
  writeFileSync(join(out, 'stamp-late.jpg'), Buffer.from(lateB64, 'base64'));
  await shot(page, 'stamp-late');
  const lateRow = (await fake.db.query(`select l.local_day::text as day, e.amount::int as fee from public.logs l
    join public.ledger e on e.log_id = l.id where l.user_id = ${lit(khov)} and l.late_proof`)).rows;
  assert.deepEqual(lateRow, [{ day: '2026-11-09', fee: 10 }]);
  // The feed and the record show the Day it was done, and when it was logged.
  await page.goto(`${APP}/#/group`);
  await page.getByRole('button', { name: 'Feed', exact: true }).click();
  const lateItem = page.locator('article.feed-item', { hasText: 'Run · 35 min' });
  await lateItem.getByText('Mon 9 Nov, 7:00 am').waitFor();
  await lateItem.getByText('· logged Tue 10 Nov').waitFor();
  await lateItem.getByText('Late proof: $10 (Clause 17(c))').waitFor();
  await shot(page, 'feed-late');
  await page.goto(`${APP}/#/member/${khov}`);
  const lateCard = page.locator('.card', { hasText: 'Run · 35 min' });
  await lateCard.getByText('· logged Tue 10 Nov').waitFor();
  await lateCard.getByRole('button', { name: 'Undo' }).click();
  await lateCard.waitFor({ state: 'detached' });
  assert.equal((await fake.db.query(`select count(*)::int as n from public.ledger where user_id = ${lit(khov)} and kind = 'late_proof'`)).rows[0].n, 0);
  await page.goto(`${APP}/#/log`);
  await page.getByText('3 / 7').waitFor();
  ok('an earlier Day: picked, finish time asked, late proof $10, shown on the stamp, feed and record; undo takes the fee too');

  // ---- the group and a member's record
  await page.getByRole('link', { name: 'Group' }).click();
  await page.getByRole('heading', { name: 'The group' }).waitFor();
  await page.getByText('Opposition Leader').waitFor();
  assert.equal(await page.locator('a.member').count(), 14);
  const mine = page.locator('a.member.selected');
  assert.match(await mine.innerText(), /Khov[\s\S]*3 \/ 7[\s\S]*4/);
  assert.match(await page.locator('a.member', { hasText: 'Manny' }).innerText(), /1 \/ 5[\s\S]*3/);
  assert.match(await page.locator('a.member', { hasText: 'Rad' }).innerText(), /1 \/ 4[\s\S]*0/);
  await shot(page, 'group');
  await mine.getByText('+1 extra').waitFor();
  assert.equal(await mine.locator('img.rank-icon').getAttribute('alt'), 'Silver');
  assert.equal(await mine.locator('.avatar img').count(), 1);
  ok('group lists all 14 with tallies, streaks, extras and pictures');

  await page.getByRole('button', { name: 'Standings' }).click();
  const khovRow = page.locator('a.member', { hasText: 'Khov' });
  await khovRow.locator('.points-col', { hasText: '4' }).waitFor(); // 4 completed weeks
  // Icons show each member's rank: Khov and Gilly are Silver (4 weeks); Manny has 3 (one week excused) so Bronze.
  assert.equal(await khovRow.locator('img.rank-icon').getAttribute('alt'), 'Silver');
  assert.equal(await page.locator('a.member', { hasText: 'Gilly' }).locator('img.rank-icon').getAttribute('alt'), 'Silver');
  assert.equal(await page.locator('a.member', { hasText: 'Manny' }).locator('img.rank-icon').getAttribute('alt'), 'Bronze');
  assert.equal(await page.locator('a.member').count(), 14);
  const pts = await page.locator('.points-col').allInnerTexts();
  assert.deepEqual(pts.map(Number), [...pts.map(Number)].sort((a, b) => b - a)); // highest points first
  await shot(page, 'standings');
  await page.getByRole('button', { name: 'Feed', exact: true }).click();
  const first = page.locator('.feed-item').first();
  await first.getByText('Hike · 2 h').waitFor();
  await first.getByText('Extra', { exact: true }).waitFor();
  const top = page.locator('.feed-item', { hasText: 'Gym · 52 min' });
  await top.getByText('Gym · 52 min').waitFor();
  assert.match(await top.innerText(), /Khov[\s\S]*3 \/ 7/);
  assert.equal(await top.getByRole('button', { name: /^Love/ }).isDisabled(), true); // not your own
  assert.equal(await page.getByText('Bench 80 kg x 5').count(), 0); // notes never reach the feed
  await page.getByRole('button', { name: 'Tallies' }).click();
  ok('standings and feed');

  // Silver unlocks Slate and the corner marks.
  await page.goto(`${APP}/#/rewards`);
  await page.getByRole('button', { name: 'Slate bar', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="Slate bar"]')?.getAttribute('aria-pressed') === 'true');
  await page.getByRole('button', { name: 'Corner marks frame', exact: true }).click();
  await page.waitForFunction(() => document.querySelector('button[aria-label="Corner marks frame"]')?.getAttribute('aria-pressed') === 'true');
  assert.equal(await page.getByRole('button', { name: 'Keyline frame, unlocks at Platinum' }).isDisabled(), true);
  await page.waitForTimeout(600);
  const previewB64 = await page.evaluate(async () => {
    const buf = await (await fetch(document.querySelector('img.stamp-img').src)).arrayBuffer();
    let s = ''; new Uint8Array(buf).forEach((b) => { s += String.fromCharCode(b); });
    return btoa(s);
  });
  writeFileSync(join(out, 'stamp-silver-preview.jpg'), Buffer.from(previewB64, 'base64'));
  await shot(page, 'rewards-silver');
  ok('rewards: Silver unlocks Slate and corner marks');
  await page.goto(`${APP}/#/group`);
  await page.getByRole('heading', { name: 'The group' }).waitFor();

  await mine.click();
  await page.getByRole('heading', { name: 'Khov' }).waitFor();
  // Tap the profile picture to see it full size.
  await page.getByRole('button', { name: 'See Khov\'s picture full size' }).click();
  await page.getByRole('dialog', { name: 'Khov\'s picture' }).locator('img').waitFor();
  await shot(page, 'picture-zoom');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByText('Gym · 52 min').waitFor();
  await page.getByText('Bench 80 kg x 5').waitFor(); // private note, shown only to Khov
  await page.waitForFunction(() => document.querySelectorAll('.thumb img').length >= 1);
  await shot(page, 'member');
  // A past session's stamp can be made again and shared later.
  await page.locator('.card', { hasText: 'Gym · 52 min' }).getByRole('button', { name: 'Share stamp' }).click();
  const again = page.getByRole('dialog', { name: 'Your stamp' }).locator('img');
  await again.waitFor();
  assert.match(await again.getAttribute('alt'), /Khov, Gym, 52 min, 3 of 7/);
  assert.deepEqual(await again.evaluate(async (img) => { await img.decode(); return [img.naturalWidth, img.naturalHeight]; }), [1080, 1440]);
  await shot(page, 'restamp');
  await page.getByRole('dialog').getByRole('button', { name: 'Close' }).click();
  await page.getByRole('button', { name: 'Previous week' }).click();
  await page.getByText('Week of Mon 2 Nov').waitFor();
  await page.getByText('7 of 7 done').waitFor();
  ok('member record shows proof photos and past weeks; picture opens full size');

  // ---- the Kitty
  await page.getByRole('link', { name: 'Kitty' }).click();
  await page.getByRole('heading', { name: 'The Kitty' }).waitFor();
  await page.getByText('Missed goals: $50, however many were missed.', { exact: false }).waitFor();
  await page.getByText('Finished weeks to decide').waitFor();
  assert.equal(await page.locator('.kitty-num').first().innerText(), '$155');
  assert.equal(await page.locator('.kitty-num').nth(1).innerText(), '$70');
  await shot(page, 'kitty');
  await page.locator('.card.owed', { hasText: 'Rad' }).getByRole('button', { name: 'Mark paid' }).click();
  await page.waitForFunction(() => document.querySelector('.kitty-num').textContent === '$225');
  await page.locator('.card', { hasText: 'Dakey' }).getByText('Missed goals $50').waitFor();
  await page.locator('.card', { hasText: 'Dakey' }).getByRole('button', { name: /Issue \$50 forfeit/ }).click();
  await page.waitForFunction(() => document.querySelectorAll('.kitty-num')[1].textContent === '$50');
  await page.locator('.card.owed', { hasText: 'Dakey' }).waitFor();
  ok('Kitty: totals, mark paid, issue a forfeit');

  // ---- More: profile, members, rules
  await page.getByRole('link', { name: 'More' }).click();
  await page.getByText('Members', { exact: true }).waitFor();
  const code = await page.getByLabel('Join code (give this to new members)').inputValue();
  assert.ok(code.length >= 6);
  await shot(page, 'more');
  await page.locator('.card', { hasText: 'sauce@example.com' }).getByRole('button').first().click();
  await page.getByLabel('Office (shown under the name)').fill('Leader of the Opposition');
  await page.getByRole('button', { name: 'Save Sauce' }).click();
  await page.getByText('Leader of the Opposition').waitFor();
  // An admin can set another member's profile picture.
  await page.getByRole('button', { name: /sauce@example\.com/ }).click();
  await page.setInputFiles('input[aria-label="Choose a profile picture for Sauce"]', selfiePath);
  await page.getByRole('button', { name: /sauce@example\.com/ }).locator('.avatar img').waitFor();
  await page.getByRole('button', { name: /sauce@example\.com/ }).click();
  assert.equal(await page.getByLabel('New members can set goals for the week they join').isChecked(), true);
  ok('admin can edit a member');

  // Still signed in after a reload, then sign out and back in.
  await page.reload();
  await page.getByRole('heading', { name: 'More' }).waitFor();
  await page.getByRole('button', { name: 'Sign out' }).click();
  await page.getByRole('heading', { name: 'Sign in' }).waitFor();
  await page.getByLabel('Email').fill('khov@example.com');
  await page.getByLabel('Password').fill('wrong-password');
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  await page.getByText('do not match').waitFor();
  await page.getByLabel('Password').fill('correct-horse');
  await page.getByRole('button', { name: 'Sign in' }).last().click();
  await page.getByRole('heading', { name: 'More' }).waitFor();
  ok('sign out and back in');

  // ---- a new member needs the join code and gets no admin powers
  const p2 = await newPage();
  await p2.goto(APP);
  await p2.getByRole('button', { name: 'New here' }).click();
  await p2.getByLabel('Email').fill('newbie@example.com');
  await p2.getByLabel('Password').fill('another-pass');
  await p2.getByRole('button', { name: 'Create account' }).click();
  await p2.getByRole('heading', { name: 'Join the group' }).waitFor();
  await p2.getByLabel('Your name in the group').fill('Newbie');
  await shot(p2, 'join');
  await p2.getByLabel('Join code').fill('NOPE1234');
  await p2.getByRole('button', { name: 'Join', exact: true }).click();
  await p2.getByText('That join code is not right.').waitFor();
  await shot(p2, 'join-wrong-code');
  await p2.getByLabel('Join code').fill(code);
  await p2.getByRole('button', { name: 'Join', exact: true }).click();
  await p2.getByText('No goals declared this week').waitFor();
  // Joined on Tuesday, after the lock: gets 24 hours to set this first week.
  await p2.getByText('You joined part-way through the week').waitFor();
  await p2.getByRole('link', { name: 'Declare this week' }).click();
  await p2.getByText('You joined mid-week, so you can set this week\'s goals until Wed 11 Nov, 7:30 pm').waitFor();
  await p2.getByRole('button', { name: 'Gym', exact: true }).click();
  for (let i = 0; i < 2; i += 1) await p2.getByRole('button', { name: 'One more Gym' }).click();
  await p2.getByRole('button', { name: 'Save 3 goals' }).click();
  await p2.getByText('Saved.').waitFor();
  await shot(p2, 'mid-week-joiner-goals');
  await p2.getByRole('link', { name: 'Log' }).click();
  await p2.getByText('0 of 3 done').waitFor();
  await p2.getByRole('link', { name: 'Kitty' }).click();
  await p2.getByRole('heading', { name: 'The Kitty' }).waitFor();
  await p2.getByText('Forfeits and fees').waitFor();
  assert.equal(await p2.getByRole('button', { name: 'Mark paid' }).count(), 0);
  assert.equal(await p2.getByText('Finished weeks to decide').count(), 0);
  await p2.getByRole('link', { name: 'More' }).click();
  await p2.getByRole('heading', { name: 'More' }).waitFor();
  assert.equal(await p2.getByText('Rules', { exact: true }).count(), 0);
  await p2.getByRole('link', { name: 'Group' }).click();
  await p2.locator('a.member', { hasText: 'Khov' }).click();
  await p2.getByText('Gym · 52 min').waitFor();
  assert.equal(await p2.getByRole('button', { name: /Undo|Remove entry/ }).count(), 0);
  assert.equal(await p2.getByText('Bench 80 kg x 5').count(), 0); // Khov's note is private
  assert.ok(await p2.getByRole('link', { name: 'Dispute', exact: true }).count() > 0);
  ok('new member: join code enforced, no admin or Kitty controls');

  // ---- the feed: Newbie gives Khov's session the questionable face, then changes it to a love
  await p2.goto(`${APP}/#/group`);
  await p2.getByRole('button', { name: 'Feed', exact: true }).click();
  const post = p2.locator('.feed-item', { hasText: 'Gym · 52 min' });
  await post.getByText('Gym · 52 min').waitFor();
  await post.getByRole('button', { name: /^Questionable/ }).click();
  await post.getByText('🤨 Newbie').waitFor();
  await post.getByRole('button', { name: /^Love/ }).click();
  await post.getByText('💙 Newbie').waitFor();
  assert.equal(await post.getByRole('button').count(), 3); // the photo, the heart, the questionable face
  assert.equal(await post.getByText('🤨 Newbie').count(), 0);
  await p2.waitForFunction(() => document.querySelector('.feed-photo img'));
  await shot(p2, 'feed');
  ok('feed: react to someone else\'s activity, one reaction each');

  // Tapping Dispute on someone's session opens a draft about that session.
  await p2.getByRole('button', { name: 'Tallies' }).click();
  await p2.locator('a.member', { hasText: 'Khov' }).click();
  await p2.getByRole('link', { name: 'Dispute', exact: true }).first().click();
  await p2.getByRole('heading', { name: 'Draft' }).waitFor();
  await p2.getByText(/^Khov: Gym, /).waitFor();
  assert.equal(await p2.getByLabel('Another member seconds me').isChecked(), true);
  await shot(p2, 'dispute-session');
  await p2.getByRole('button', { name: 'Delete draft' }).click();
  await p2.getByRole('heading', { name: 'Disputes' }).waitFor();
  ok('dispute link on a session opens a draft');

  // ---- leave: two weeks of Sick Leave from this week. The first stands, the President or VP decides the second.
  await p2.getByRole('link', { name: 'Goals', exact: true }).click();
  await p2.getByRole('link', { name: 'Sick, injured or away? Take leave' }).click();
  await p2.getByRole('heading', { name: 'Leave' }).waitFor();
  assert.equal(await p2.getByLabel('Starting').inputValue(), '2026-11-09');
  await p2.getByText('Your goals could still be done, so Sick Leave covers this whole week.').waitFor();
  // Annual Leave has to be booked ahead, so it starts next week at the earliest.
  await p2.getByRole('button', { name: 'Annual Leave', exact: true }).click();
  await p2.waitForFunction(() => document.getElementById('leave-start').value === '2026-11-16');
  await p2.getByText('You have 4 weeks of Annual Leave left in 2026').waitFor();
  await p2.getByRole('button', { name: 'Sick or injured', exact: true }).click();
  await p2.getByRole('button', { name: 'One more week' }).click();
  await p2.getByText('add a medical certificate, or the President or VP approves them', { exact: false }).waitFor();
  await p2.getByLabel('Note (optional)').fill('Rolled ankle');
  await shot(p2, 'leave-form');
  await p2.getByRole('button', { name: 'Take Sick Leave', exact: true }).click();
  await p2.getByText('Sick Leave recorded. The President or VP has been asked about the extra weeks.').waitFor();
  await p2.getByText('This week: You are on Sick Leave.', { exact: false }).waitFor();
  await p2.getByText('Approved to 15 Nov. The rest is waiting on the President or VP. · Rolled ankle').waitFor();
  assert.equal(await p2.getByText('Next week: you are on').count(), 0);
  await shot(p2, 'leave-taken');
  await p2.getByRole('link', { name: 'Group', exact: true }).click();
  await p2.locator('a.member', { hasText: 'Newbie' }).getByText('Sick Leave').waitFor();
  ok('leave: two weeks of Sick Leave, the first approved, the second waiting on the Executive');

  // Khov (admin) approves the second week, which makes next week a leave week too.
  await page.goto(`${APP}/#/more`);
  await page.reload();
  await page.getByText('Sick Leave waiting for you').waitFor();
  await page.getByText('Newbie: Sick Leave, 2 weeks').waitFor();
  await shot(page, 'leave-approval');
  await page.getByRole('button', { name: 'Approve the rest' }).click();
  await page.getByText('Sick Leave waiting for you').waitFor({ state: 'detached' });
  await page.locator('.card', { hasText: 'Newbie · Sick Leave' }).getByText('Approved · Rolled ankle').waitFor();
  await p2.goto(`${APP}/#/leave`);
  await p2.reload();
  await p2.getByText('Next week: you are on Sick Leave.').waitFor();
  await p2.getByText('Approved · Rolled ankle').waitFor();
  // Ending it after this week puts next week back to normal.
  await p2.getByRole('button', { name: 'End after this week' }).click();
  await p2.getByText('Next week: you are on Sick Leave.').waitFor({ state: 'detached' });
  ok('leave: the Executive approves the rest; leave can be ended after this week');

  // ---- disputes: Newbie drafts, asks the Ombudsman, lodges ($10), pays; the Ombudsman reports; the Executive upholds it
  await page.goto(`${APP}/#/more`);
  await page.getByRole('button', { name: /khov@example\.com/ }).click();
  await page.getByLabel('Ombudsman (reviews and mediates disputes, sends check-ins)').check();
  await page.getByRole('button', { name: 'Save Khov' }).click();
  await page.getByRole('button', { name: /Ombudsman[\s\S]*khov@example\.com/ }).waitFor();
  await p2.goto(`${APP}/#/disputes`);
  await p2.reload();
  await p2.getByRole('heading', { name: 'Disputes' }).waitFor();
  await p2.getByRole('button', { name: 'Dispute something else' }).click();
  await p2.getByRole('heading', { name: 'Draft', exact: true }).waitFor();
  assert.equal(await p2.getByLabel('I\'m directly affected').isChecked(), true);
  await p2.getByLabel('When did the decision or event happen?').fill('2026-11-10');
  await p2.getByLabel('2. Grounds of dispute').fill('The forfeit for the group dinner should be shared, not mine alone.');
  await shot(p2, 'dispute-draft');
  await p2.getByRole('button', { name: 'Ask the Ombudsman first (no fee)' }).click();
  await p2.getByRole('heading', { name: 'Draft, with the Ombudsman for advice' }).waitFor();
  await page.goto(`${APP}/#/disputes`);
  await page.reload();
  await page.getByText('Give advice').click();
  await page.getByLabel('Your advice (only the member who asked sees it)').fill('Worth lodging. Get a seconder from the dinner.');
  await page.getByRole('button', { name: 'Send advice' }).click();
  await page.getByRole('heading', { name: 'Draft', exact: true }).waitFor();
  await p2.reload();
  await p2.getByText('Worth lodging. Get a seconder from the dinner.').waitFor();
  await shot(p2, 'dispute-advice');
  await p2.getByRole('button', { name: 'Lodge dispute · $10' }).click();
  await p2.getByRole('heading', { name: 'Waiting for the fee', exact: true }).waitFor();
  await p2.getByText('$10 owed').waitFor();
  await shot(p2, 'dispute-fee');
  ok('disputes: draft, Ombudsman advice, lodged; it waits for the $10 fee');

  // The Kitty manager marks the fee paid: the dispute goes to the Ombudsman, who reports to the Executive.
  await page.goto(`${APP}/#/kitty`);
  await page.reload();
  await page.locator('.card.owed', { hasText: 'Dispute fee' }).getByRole('button', { name: 'Mark paid' }).click();
  await page.locator('.card', { hasText: 'Dispute fee' }).getByRole('button', { name: 'Mark unpaid' }).waitFor();
  await page.goto(`${APP}/#/disputes`);
  await page.reload();
  await page.getByText('Review and mediate').click();
  await page.getByRole('heading', { name: 'With the Ombudsman', exact: true }).waitFor();
  await page.getByLabel('No agreement: your findings and recommendation for the Executive').fill('Nobody else at the dinner agrees. Recommend upholding: the bill was shared.');
  await page.getByRole('button', { name: 'Send to the Executive' }).click();
  await page.getByRole('heading', { name: 'Waiting for a verdict', exact: true }).waitFor();
  await page.getByText('Waiting for the President or VP\'s verdict').waitFor();
  await shot(page, 'dispute-verdict');
  await page.getByLabel('Verdict (reason)').fill('Upheld. Split it across the table.');
  await page.getByRole('button', { name: 'Uphold' }).click();
  await page.getByRole('heading', { name: 'Upheld', exact: true }).waitFor();
  await page.getByText('$10 refunded by the Treasurer').waitFor();
  await shot(page, 'dispute-upheld');
  await page.goto(`${APP}/#/kitty`);
  await page.reload();
  await page.locator('.card', { hasText: 'Newbie' }).getByText('The dispute succeeded: the Treasurer refunds this fee').waitFor();
  ok('disputes: fee paid, Ombudsman reports, the Executive upholds it and the fee is refunded');

  // ---- next Monday: the last Full Week (2 Nov) is repeated, since this week was not finished
  await fake.setNow('2026-11-15T23:00:00Z'); // Mon 16 Nov 10 am in Melbourne
  await page.goto(`${APP}/#/goals`);
  await page.reload();
  await page.getByText('Repeated from your last Full Week.', { exact: false }).first().waitFor();
  assert.equal(await page.locator('.goal-edit').count(), 1);
  await shot(page, 'goals-carried');
  ok('goals carry over from the last Full Week');

  // On Monday, last week's Days stay open until 11:59 pm (Clause 14): Sunday's run still counts for last week.
  await page.goto(`${APP}/#/log`);
  await page.getByText('Last week\'s Days stay open until 11:59 pm tonight', { exact: false }).waitFor();
  assert.equal(await page.locator('.chips[aria-labelledby="day-label"] .chip').count(), 8); // today, and Mon to Sun of last week
  await page.getByRole('button', { name: 'Yesterday', exact: true }).click();
  await page.getByText('Week of Mon 9 Nov').waitFor();
  await page.getByText('3 / 7').waitFor();
  await page.getByLabel('What time did you finish on Sun 15 Nov?').fill('18:00');
  await page.getByRole('button', { name: /^Run/ }).click();
  await page.getByLabel('Minutes').fill('30');
  await page.setInputFiles('input[aria-label="Choose a proof photo"]', photoPath);
  await page.getByText('Photo added').waitFor();
  assert.equal(await page.getByText('Late proof:', { exact: false }).count(), 0); // 16 hours after finishing: on time
  await shot(page, 'log-last-week');
  await page.getByRole('button', { name: /Stamp it/ }).click();
  await page.getByRole('heading', { name: 'Your stamp' }).waitFor();
  await page.getByText('Counts for last week, the week of 9 Nov').waitFor();
  await page.getByText('4 / 7').first().waitFor();
  await shot(page, 'stamp-last-week');
  ok('Monday: a Day from last week can still be logged, and counts for last week');

  // ---- missed Monday: Newbie set nothing for this week, and the deadline has passed
  await fake.setNow('2026-11-16T22:00:00Z'); // Tue 17 Nov 9 am
  await fake.db.exec(`update public.leave_requests set end_date = '2026-11-15', approved_until = '2026-11-15'
    where user_id = (select id from public.profiles where nickname = 'Newbie')`);
  await p2.goto(`${APP}/#/goals`);
  await p2.reload();
  await p2.getByText('You missed Monday\'s deadline').waitFor();
  await p2.getByText('Declaring now costs a $10 late fee.', { exact: false }).waitFor();
  await p2.getByRole('button', { name: 'Take this week as Unpaid Leave ($30)' }).waitFor();
  await shot(p2, 'missed-monday');
  await p2.getByRole('button', { name: 'Gym', exact: true }).click();
  for (let i = 0; i < 2; i += 1) await p2.getByRole('button', { name: 'One more Gym' }).click();
  await p2.getByRole('button', { name: 'Declare 3 goals ($10 late fee)' }).click();
  await p2.getByText('You missed Monday\'s deadline').waitFor({ state: 'detached' });
  await p2.goto(`${APP}/#/kitty`);
  await p2.reload();
  await p2.locator('.card.owed', { hasText: 'Late declaration, week of 16 Nov' }).waitFor();
  ok('missed Monday: declare late for the $10 fee (or take Unpaid Leave)');

  assert.deepEqual(problems, []);
  console.log('\nAll app checks passed.');
} catch (e) {
  console.log(`\nFAIL: ${e.message}`);
  if (problems.length) console.log(problems.join('\n'));
  process.exitCode = 1;
  try {
    const pages = browser.contexts().flatMap((c) => c.pages());
    for (const [i, p] of pages.entries()) await p.screenshot({ path: join(out, `failure-${i}.png`), fullPage: true });
  } catch { /* ignore */ }
} finally {
  await browser.close();
  stopPreview();
  await fake.close();
  process.exit(process.exitCode || 0);
}
