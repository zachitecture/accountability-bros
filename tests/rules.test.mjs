// Checks the database rules by running the real schema.sql in a local Postgres.
// Run with: npm run test:rules
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const { db, asUser, call, newUser, setNow } = await createDb();
let passed = 0;
async function test(name, fn) {
  try {
    await fn();
    passed += 1;
    console.log(`  ok  ${name}`);
  } catch (e) {
    console.log(`FAIL  ${name}\n      ${e.message}`);
    process.exitCode = 1;
  }
}
async function fails(promise, pattern) {
  let err = null;
  try { await promise; } catch (e) { err = e; }
  assert.ok(err, `expected an error matching ${pattern}`);
  assert.match(err.message, pattern);
}

// Melbourne is UTC+11 in November. Monday 2 Nov and Monday 9 Nov 2026.
const MON_2_NOV_10AM = '2026-11-01T23:00:00Z';
const MON_9_NOV_10AM = '2026-11-08T23:00:00Z';
const MON_9_NOV_1159PM = '2026-11-09T12:59:30Z';
const TUE_10_NOV_1201AM = '2026-11-09T13:00:01Z'; // still Monday 1pm in London
const TUE_10_NOV_614PM = '2026-11-10T07:14:00Z';
const MON_16_NOV_10AM = '2026-11-15T23:00:00Z';

await setNow(MON_2_NOV_10AM);
// These checks run from early November, so the Terms' rules apply from the start here.
await db.query(`update public.settings set terms_start = '2026-10-26'`);
const khov = await newUser('khov@example.com');
const gilly = await newUser('gilly@example.com');
const dija = await newUser('dija@example.com');
const rad = await newUser('rad@example.com');
const stranger = await newUser('stranger@example.com');
let joinCode;

await test('tables cannot be read or written directly', async () => {
  for (const t of ['profiles', 'goals', 'logs', 'ledger', 'settings', 'week_notes', 'week_rulings']) {
    await fails(asUser(khov, `select * from public.${t}`), /permission denied/);
  }
  await fails(asUser(khov, `insert into public.logs (user_id) values ('${khov}')`), /permission denied/);
});

await test('signed-out visitors cannot call anything', async () => {
  await fails(call(null, 'get_state', {}, 'anon'), /permission denied/);
  await fails(call(null, 'get_group', {}, 'anon'), /permission denied/);
});

await test('helper functions cannot be called from outside', async () => {
  await fails(call(khov, 'streak', { p_user: khov }), /permission denied/);
  await fails(call(khov, 'me'), /permission denied/);
});

await test('someone who has not joined sees nothing', async () => {
  const s = await call(stranger, 'get_state');
  assert.equal(s.member, false);
  assert.equal(s.first, true);
  await fails(call(stranger, 'get_group'), /not joined/);
  await fails(call(stranger, 'get_kitty'), /not joined/);
});

await test('first member joins without a code and becomes admin', async () => {
  const s = await call(khov, 'join_group', { p_code: '', p_nickname: 'Khov', p_timezone: 'Australia/Melbourne' });
  assert.equal(s.member, true);
  assert.equal(s.me.is_admin, true);
  assert.equal(s.me.can_manage_kitty, true);
  assert.equal(s.week_start, '2026-11-02');
  joinCode = (await call(khov, 'get_admin_settings')).join_code;
  assert.ok(joinCode.length >= 6);
});

await test('everyone after that needs the join code', async () => {
  await fails(call(gilly, 'join_group', { p_code: 'WRONG', p_nickname: 'Gilly', p_timezone: 'Australia/Melbourne' }), /join code/);
  await fails(call(gilly, 'join_group', { p_code: joinCode, p_nickname: 'khov', p_timezone: 'Australia/Melbourne' }), /already has that name/);
  const s = await call(gilly, 'join_group', { p_code: joinCode.toLowerCase(), p_nickname: 'Gilly', p_timezone: 'Australia/Melbourne' });
  assert.equal(s.me.is_admin, false);
  await call(dija, 'join_group', { p_code: joinCode, p_nickname: 'Dija', p_timezone: 'Europe/London' });
  await call(rad, 'join_group', { p_code: joinCode, p_nickname: 'Rad', p_timezone: 'Not/AZone' });
  const members = await call(khov, 'list_members');
  assert.equal(members.length, 4);
  assert.equal(members.find((m) => m.nickname === 'Rad').timezone, 'Australia/Melbourne');
  assert.equal(members.find((m) => m.nickname === 'Dija').email, 'dija@example.com');
});

await test('only admins manage members and rules', async () => {
  await fails(call(gilly, 'list_members'), /Executive/);
  await fails(call(gilly, 'update_settings', { p_patch: { forfeit_per_member: 0 } }), /Executive/);
  await fails(call(gilly, 'get_admin_settings'), /Executive/);
  await call(khov, 'update_member', { p_user: gilly, p_patch: { is_admin: true, can_manage_kitty: true, title: 'President', sort_order: 1 } });
  await call(khov, 'update_member', { p_user: dija, p_patch: { can_manage_kitty: true, title: 'Treasurer' } });
  await fails(call(khov, 'update_member', { p_user: khov, p_patch: { is_admin: false } }), /own admin/);
  const s = await call(gilly, 'get_state');
  assert.equal(s.me.is_admin, true);
  assert.equal(s.me.title, 'President');
});

let khovGym;
await test('week of 2 Nov: goals and a completed week', async () => {
  const w = await call(khov, 'save_goals', { p_week: '2026-11-02', p_goals: [{ activity: 'Gym', category: 'physical', target: 1 }], p_reason: 'Easing back in' });
  assert.equal(w.goals.length, 1);
  assert.equal(w.reason, 'Easing back in');
  khovGym = w.goals[0].id;
  const log = await call(khov, 'log_activity', { p_goal_id: khovGym, p_duration: 45, p_photo_path: `${khov}/a.jpg` });
  assert.equal(log.done, 1);
  assert.equal(log.total, 1);
  const r = await call(rad, 'save_goals', { p_week: '2026-11-02', p_goals: [{ activity: 'Gym', category: 'physical', target: 2 }], p_reason: 'Injury' });
  await call(rad, 'log_activity', { p_goal_id: r.goals[0].id, p_duration: 40, p_photo_path: `${rad}/a.jpg` });
  await call(gilly, 'save_goals', { p_week: '2026-11-02', p_goals: [{ activity: 'Run', category: 'physical', target: 3 }] });
});

await test('under the minimum needs a reason', async () => {
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Run', category: 'physical', target: 2 }] }), /under the minimum of 3/);
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-10', p_goals: [] }), /Monday/);
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-23', p_goals: [{ activity: 'Run', category: 'physical', target: 3 }] }), /this week or next week/);
});

let goals;
await test('week of 9 Nov: declare 7 before the Monday lock', async () => {
  await setNow(MON_9_NOV_10AM);
  const s = await call(khov, 'get_state');
  assert.equal(s.week_start, '2026-11-09');
  assert.equal(s.locked, false);
  const w = await call(khov, 'save_goals', {
    p_week: '2026-11-09',
    p_goals: [
      { activity: 'Gym', category: 'physical', target: 4 },
      { activity: 'Soccer training', category: 'physical', target: 2 },
      { activity: 'Run', category: 'physical', target: 1 },
    ],
  });
  goals = Object.fromEntries(w.goals.map((g) => [g.activity, g.id]));
  assert.equal(w.editable, true);
  assert.equal(w.history.at(-1).declared, 1);
  assert.equal(w.history.at(-1).done, 1);
  await setNow(MON_9_NOV_1159PM);
  const w2 = await call(khov, 'save_goals', {
    p_week: '2026-11-09',
    p_goals: w.goals.map((g) => ({ id: g.id, activity: g.activity, category: g.category, target: g.target })),
  });
  assert.equal(w2.goals.length, 3);
});

await test('goals lock when Monday ends, in each member\'s own time zone', async () => {
  await setNow(TUE_10_NOV_1201AM);
  assert.equal((await call(khov, 'get_state')).locked, true);
  await fails(call(khov, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Walk', category: 'physical', target: 3 }] }), /locked on Monday/);
  // Next week is still open.
  const next = await call(khov, 'save_goals', { p_week: '2026-11-16', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] });
  assert.equal(next.editable, true);
  // It is still Monday afternoon in London, so Dija can still declare.
  assert.equal((await call(dija, 'get_state')).locked, false);
  const d = await call(dija, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Swim', category: 'physical', target: 3 }] });
  assert.equal(d.goals.length, 1);
  // The Executive can still fix another member's goals after the lock, not their own.
  await fails(call(rad, 'save_goals', { p_week: '2026-11-09', p_goals: [], p_user: khov }), /Executive/);
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }], p_user: rad }), /technical fault/);
  const fixed = await call(gilly, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }], p_user: rad,
    p_fix_reason: 'His goals did not save on Monday (app fault)' });
  assert.equal(fixed.nickname, 'Rad');
  // The fix is on Rad's record for everyone to see (Clause 14).
  const seen = await call(dija, 'get_member', { p_user: rad, p_week: '2026-11-09' });
  assert.equal(seen.changes[0].reason, 'His goals did not save on Monday (app fault)');
  assert.match(seen.changes[0].what, /changed from nothing to Gym x3/);
  assert.equal(seen.changes[0].by, 'Gilly');
});

let firstLog;
await test('logging: server time, tally, and the photo must be your own', async () => {
  await setNow(TUE_10_NOV_614PM);
  await fails(call(khov, 'log_activity', { p_goal_id: goals.Gym, p_duration: 52, p_photo_path: `${rad}/x.jpg` }), /proof photo/);
  await fails(call(khov, 'log_activity', { p_goal_id: goals.Gym, p_duration: 0, p_photo_path: `${khov}/b.jpg` }), /minutes/);
  await fails(call(rad, 'log_activity', { p_goal_id: goals.Gym, p_duration: 52, p_photo_path: `${rad}/b.jpg` }), /not found/);
  await fails(call(khov, 'log_activity', { p_goal_id: khovGym, p_duration: 52, p_photo_path: `${khov}/b.jpg` }), /not from this week/);
  firstLog = await call(khov, 'log_activity', { p_goal_id: goals.Gym, p_duration: 52, p_photo_path: `${khov}/b.jpg` });
  assert.equal(firstLog.done, 1);
  assert.equal(firstLog.total, 7);
  assert.equal(firstLog.flag_short, false);
  assert.equal(firstLog.flag_same_day, false);
  assert.equal(new Date(firstLog.logged_at).toISOString(), '2026-11-10T07:14:00.000Z');
  await fails(call(khov, 'log_activity', { p_goal_id: goals.Run, p_duration: 30, p_photo_path: `${khov}/b.jpg` }), /already been used/);
});

await test('short sessions are flagged; a second of the same activity that day is only an extra', async () => {
  // Physical has to be over 20 minutes (Clause 11(a)).
  const short = await call(khov, 'log_activity', { p_goal_id: goals['Soccer training'], p_duration: 20, p_photo_path: `${khov}/c.jpg` });
  assert.deepEqual([short.flag_short, short.flag_same_day, short.extra, short.done], [true, false, false, 2]);
  // Two gym sessions on one day count once (Clause 15(a)): the second is kept as an extra.
  const twice = await call(khov, 'log_activity', { p_goal_id: goals.Gym, p_duration: 45, p_photo_path: `${khov}/d.jpg` });
  assert.deepEqual([twice.extra, twice.flag_same_day, twice.done, twice.activity], [true, true, 2, 'Gym']);
  const run = await call(khov, 'log_activity', { p_goal_id: goals.Run, p_duration: 26, p_photo_path: `${khov}/e.jpg` });
  assert.equal(run.flag_short, false);
  assert.equal(run.done, 3);
  await fails(call(khov, 'log_activity', { p_goal_id: goals.Run, p_duration: 30, p_photo_path: `${khov}/e2.jpg` }), /already done all 1/);
  const g = await call(rad, 'get_group');
  const row = g.members.find((m) => m.nickname === 'Khov');
  assert.equal(row.done, 3);
  assert.equal(row.total, 7);
  assert.equal(row.flags, 2);
  assert.equal(g.members[0].nickname, 'Gilly'); // list position 1
});

await test('a goal with activity logged cannot be removed or cut below what is done', async () => {
  const fix = 'Testing a fault fix';
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-09', p_goals: [{ id: goals.Gym, activity: 'Gym', category: 'physical', target: 1 }], p_user: khov }), /technical fault/);
  await fails(call(gilly, 'save_goals', { p_week: '2026-11-09', p_goals: [{ activity: 'Walk', category: 'physical', target: 7 }], p_user: khov, p_fix_reason: fix }), /cannot be removed/);
  const w = await call(khov, 'get_week');
  assert.equal(w.goals.length, 3);
});

await test('undo: 15 minutes for yourself, then only another admin', async () => {
  const m = await call(rad, 'get_member', { p_user: khov });
  assert.equal(m.logs.length, 4);
  assert.equal(m.logs[0].can_undo, false); // Rad is not an admin
  await fails(call(rad, 'undo_log', { p_log_id: firstLog.id }), /Executive/);
  await setNow('2026-11-10T07:30:00Z');
  await fails(call(khov, 'undo_log', { p_log_id: firstLog.id }), /15 minutes/);
  await setNow('2026-11-10T07:20:00Z');
  await call(khov, 'undo_log', { p_log_id: firstLog.id });
  assert.equal((await call(khov, 'get_week')).goals[0].done, 0);
  const again = await call(khov, 'log_activity', { p_goal_id: goals.Gym, p_duration: 52, p_photo_path: `${khov}/f.jpg` });
  assert.equal(again.extra, false); // the extra gym earlier that day does not count, so this one does
  await setNow('2026-11-11T07:20:00Z');
  await fails(call(gilly, 'undo_log', { p_log_id: again.id }), /Say why/);
  await call(gilly, 'undo_log', { p_log_id: again.id, p_reason: 'Duplicate upload after an app error' });
  assert.equal((await call(khov, 'get_week')).goals[0].done, 0);
  const changes = (await call(rad, 'get_member', { p_user: khov })).changes;
  assert.match(changes[0].what, /^Removed Gym, 52 min, logged Tue 10 Nov/);
  assert.equal(changes[0].reason, 'Duplicate upload after an app error');
});

await test('streaks count complete weeks and skip excused ones', async () => {
  const g = await call(khov, 'get_group');
  assert.equal(g.members.find((m) => m.nickname === 'Khov').streak, 1);
  assert.equal(g.members.find((m) => m.nickname === 'Rad').streak, 0);
  for (const [goal, n] of [[goals.Gym, 4], [goals['Soccer training'], 1]]) {
    for (let i = 0; i < n; i += 1) {
      await setNow(`2026-11-1${2 + i}T07:00:00Z`);
      await call(khov, 'log_activity', { p_goal_id: goal, p_duration: 60, p_photo_path: `${khov}/s-${goal}-${i}.jpg` });
    }
  }
  const after = await call(khov, 'get_group');
  const me = after.members.find((m) => m.nickname === 'Khov');
  assert.equal(me.done, 7);
  assert.equal(me.streak, 2);
});

await test('the Kitty: misses, forfeits and who may mark them paid', async () => {
  await setNow(MON_16_NOV_10AM);
  await fails(call(rad, 'issue_forfeit', { p_user: gilly, p_week: '2026-11-09' }), /Kitty managers/);
  const k = await call(gilly, 'get_kitty');
  assert.equal(k.can_manage, true);
  assert.equal(k.eligible_count, 4);
  assert.equal(k.forfeit_amount, 50);
  const missedOf = (kitty) => kitty.misses.map((m) => `${m.nickname} ${m.week_start} ${m.done}/${m.total} ${m.amount}`).sort();
  // Monday: proof for the week of 9 Nov can still be posted until 11:59 pm (Clause 14), so it isn't listed yet.
  assert.deepEqual(missedOf(k), ['Dija 2026-11-02 0/0 50', 'Gilly 2026-11-02 0/3 50', 'Rad 2026-11-02 1/2 50']);
  await fails(call(gilly, 'issue_forfeit', { p_user: rad, p_week: '2026-11-09' }), /until 11:59 pm Monday/);
  await setNow('2026-11-16T14:00:00Z'); // Tue 17 Nov, 1 am in Melbourne
  // Dija is in London, where it is still Monday: her proof for 9 Nov is still open, so only 2 Nov shows.
  // Gilly had no Full Week to repeat, so nothing carried into 9 Nov: the $50 late declaration fee.
  assert.deepEqual(missedOf(await call(gilly, 'get_kitty')),
    ['Dija 2026-11-02 0/0 50', 'Gilly 2026-11-02 0/3 50', 'Gilly 2026-11-09 0/0 50', 'Rad 2026-11-02 1/2 50', 'Rad 2026-11-09 0/3 50']);
  assert.equal((await call(gilly, 'get_kitty')).misses.find((m) => m.nickname === 'Gilly' && m.week_start === '2026-11-09').why, 'Nothing declared: late declaration fee');
  assert.equal((await call(rad, 'get_kitty')).misses.length, 0);
  await fails(call(gilly, 'issue_forfeit', { p_user: rad, p_week: '2026-11-16' }), /not finished/);
  const k2 = await call(gilly, 'issue_forfeit', { p_user: rad, p_week: '2026-11-09' });
  assert.equal(k2.owed, 50);
  assert.equal(k2.entries[0].due_date, '2026-11-27');
  await fails(call(gilly, 'issue_forfeit', { p_user: rad, p_week: '2026-11-09' }), /already exists/);
  await call(khov, 'issue_forfeit', { p_user: gilly, p_week: '2026-11-02' });
  const mine = (await call(gilly, 'get_kitty')).entries.find((e) => e.nickname === 'Gilly');
  await fails(call(gilly, 'set_paid', { p_id: mine.id, p_paid: true }), /Another Kitty manager/);
  await fails(call(gilly, 'delete_entry', { p_id: mine.id }), /Another Kitty manager/);
  await fails(call(rad, 'set_paid', { p_id: mine.id, p_paid: true }), /Kitty managers/);
  const k3 = await call(dija, 'set_paid', { p_id: mine.id, p_paid: true });
  assert.equal(k3.in_kitty, 50);
  assert.equal(k3.owed, 50);
  await fails(call(gilly, 'excuse_week', { p_user: gilly, p_week: '2026-11-09' }), /Another Kitty manager/);
  const k4 = await call(khov, 'excuse_week', { p_user: rad, p_week: '2026-11-02', p_note: 'Injured' });
  assert.equal(k4.misses.some((m) => m.nickname === 'Rad' && m.week_start === '2026-11-02'), false);
  const k5 = await call(khov, 'add_entry', { p_user: rad, p_kind: 'fee', p_amount: 15, p_note: 'Dispute handling fee' });
  assert.equal(k5.owed, 65);
  await fails(call(khov, 'add_entry', { p_user: rad, p_kind: 'reused_proof', p_amount: 50, p_note: 'Old photo' }), /week/);
});

await test('rules are settings the Executive can change', async () => {
  const s = await call(khov, 'update_settings', { p_patch: { min_physical_minutes: 30, forfeit_amount: 40, join_code: 'newcode1' } });
  assert.equal(s.min_physical_minutes, 30);
  assert.equal(s.join_code, 'NEWCODE1');
  assert.equal((await call(khov, 'get_kitty')).forfeit_amount, 40);
  await fails(call(khov, 'update_settings', { p_patch: { weekly_cap: -1 } }), /between 0 and 1000/);
  await call(khov, 'update_settings', { p_patch: { min_physical_minutes: 20, forfeit_amount: 50 } });
  await fails(call(khov, 'update_settings', { p_patch: { join_code: 'abc' } }), /6 to 24/);
  await fails(call(stranger, 'join_group', { p_code: joinCode, p_nickname: 'Sneaky', p_timezone: 'UTC' }), /join code/);
});

await test('a paused member is locked out and leaves the group list', async () => {
  await call(khov, 'update_member', { p_user: rad, p_patch: { active: false } });
  assert.equal((await call(rad, 'get_state')).paused, true);
  await fails(call(rad, 'get_group'), /paused/);
  assert.equal((await call(khov, 'get_group')).members.length, 3);
  await call(khov, 'update_member', { p_user: rad, p_patch: { active: true } });
});

await test('joining mid-week: 24 hours to set goals for that first week', async () => {
  await setNow('2026-11-18T02:00:00Z'); // Wed 18 Nov, 1 pm in Melbourne
  const late = await newUser('late@example.com');
  const s = await call(late, 'join_group', { p_code: 'NEWCODE1', p_nickname: 'Late', p_timezone: 'Australia/Melbourne' });
  assert.equal(s.locked, false);
  assert.equal(s.grace, true);
  assert.equal(new Date(s.edit_until).toISOString(), '2026-11-19T02:00:00.000Z');
  const w = await call(late, 'save_goals', { p_week: '2026-11-16', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] });
  assert.equal(w.editable, true);
  await call(late, 'log_activity', { p_goal_id: w.goals[0].id, p_duration: 40, p_photo_path: `${late}/a.jpg` });
  // Members who were already in before the lock get no such window.
  assert.equal((await call(khov, 'get_state')).locked, true);
  await fails(call(khov, 'save_goals', { p_week: '2026-11-16', p_goals: [{ activity: 'Walk', category: 'physical', target: 3 }] }), /locked on Monday/);
  // A week they joined part-way through is not treated as a missed week.
  await setNow('2026-11-19T03:30:00Z');
  assert.equal((await call(late, 'get_state')).locked, true);
  await fails(call(late, 'save_goals', { p_week: '2026-11-16', p_goals: [{ activity: 'Gym', category: 'physical', target: 4 }] }), /locked on Monday/);
  // The Executive can switch the window off.
  const later = await newUser('later@example.com');
  await call(khov, 'update_settings', { p_patch: { first_week_grace: false } });
  const s2 = await call(later, 'join_group', { p_code: 'NEWCODE1', p_nickname: 'Later', p_timezone: 'Australia/Melbourne' });
  assert.equal(s2.locked, true);
  await fails(call(later, 'save_goals', { p_week: '2026-11-16', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] }), /locked on Monday/);
  await call(khov, 'update_settings', { p_patch: { first_week_grace: true } });
  await setNow('2026-11-23T02:00:00Z');
  assert.equal((await call(khov, 'get_kitty')).misses.some((m) => m.nickname === 'Late' || m.nickname === 'Later'), false);
});

const forfeitOf = async (uid, week) => (await call(khov, 'get_kitty')).entries.find((e) => e.kind === 'forfeit' && e.week_start === week && e.user_id === uid);
const late = (await call(khov, 'list_members')).find((m) => m.nickname === 'Late').id;
const later = (await call(khov, 'list_members')).find((m) => m.nickname === 'Later').id;
let khovLog;

await test('private notes: only the member who logged the session sees them', async () => {
  await setNow('2026-11-30T02:00:00Z'); // Mon 30 Nov
  // Khov did nothing in the week of 16 Nov, so nothing carried over: he declares himself.
  let w = await call(khov, 'get_week');
  assert.equal(w.goals.length, 0);
  w = await call(khov, 'save_goals', { p_week: '2026-11-30', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] });
  const gym = w.goals.find((g) => g.category === 'physical');
  const l = await call(khov, 'log_activity', { p_goal_id: gym.id, p_duration: 50, p_photo_path: `${khov}/n.jpg`, p_note: 'Felt strong, new PB on squat' });
  khovLog = l.id;
  assert.equal((await call(khov, 'get_member', { p_user: khov })).logs[0].note, 'Felt strong, new PB on squat');
  assert.equal((await call(gilly, 'get_member', { p_user: khov })).logs[0].note, '');
  assert.equal('note' in l, false); // not sent back for the stamp
});

await test('standings: points (completed weeks) first, then streak', async () => {
  const st = await call(rad, 'get_standings');
  assert.equal(st.members.length, 6);
  assert.equal(st.members[0].place, 1);
  for (let i = 1; i < st.members.length; i += 1) {
    const [x, y] = [st.members[i - 1], st.members[i]];
    assert.ok(x.points > y.points || (x.points === y.points && x.streak >= y.streak), 'sorted by points, then streak');
  }
  assert.equal(st.season, 1);
  await fails(call(rad, 'get_leaderboard'), /does not exist|permission denied/); // the hours leaderboard is gone
});

await test('feed: everyone\'s activities, one reaction each, never your own', async () => {
  const f = await call(gilly, 'get_feed');
  assert.equal(f.items[0].id, khovLog);
  assert.equal(f.items[0].nickname, 'Khov');
  assert.equal(f.items[0].done, 1);
  assert.equal('note' in f.items[0], false); // private notes stay private
  await fails(call(khov, 'react_to_log', { p_log_id: khovLog, p_kind: 'like' }), /your own activity/);
  await fails(call(gilly, 'react_to_log', { p_log_id: khovLog, p_kind: 'like' }), /Unknown reaction/);
  let r = await call(gilly, 'react_to_log', { p_log_id: khovLog, p_kind: 'hmm' });
  assert.equal(r.mine, 'hmm');
  await call(rad, 'react_to_log', { p_log_id: khovLog, p_kind: 'love' });
  r = await call(gilly, 'react_to_log', { p_log_id: khovLog, p_kind: 'love' }); // switches, does not add
  assert.deepEqual([r.love, r.hmm], [['Gilly', 'Rad'], []]);
  r = await call(gilly, 'react_to_log', { p_log_id: khovLog, p_kind: null });
  assert.deepEqual([r.mine, r.love], [null, ['Rad']]);
  assert.deepEqual((await call(khov, 'get_feed', { p_limit: 1 })).items[0].reactions.love, ['Rad']);
  assert.equal((await call(khov, 'get_feed', { p_limit: 1 })).more, true);
  await fails(asUser(khov, 'select * from public.log_reactions'), /permission denied/);
  await fails(call(stranger, 'get_feed'), /not joined/);
});

await test('extras: not in the tally or the points, disputable', async () => {
  const khovRow = async (who) => (await call(who, 'get_group')).members.find((m) => m.nickname === 'Khov');
  const points = async () => (await call(khov, 'get_standings')).members.find((m) => m.nickname === 'Khov').points;
  const before = await khovRow(khov);
  const pointsBefore = await points();
  await fails(call(khov, 'log_extra', { p_activity: ' ', p_category: 'physical', p_duration: 30, p_photo_path: `${khov}/x0.jpg` }), /Say what you did/);
  await fails(call(khov, 'log_extra', { p_activity: 'Hike', p_category: 'physical', p_duration: 30, p_photo_path: `${rad}/x0.jpg` }), /proof photo/);
  await fails(call(khov, 'log_extra', { p_activity: 'Hike', p_category: 'cardio', p_duration: 30, p_photo_path: `${khov}/x0.jpg` }), /Unknown activity type/);
  await setNow('2026-11-30T02:00:30Z');
  const hike = await call(khov, 'log_extra', { p_activity: 'Hike', p_category: 'physical', p_duration: 120, p_photo_path: `${khov}/x1.jpg`, p_note: 'Dandenongs' });
  assert.equal(hike.extra, true);
  assert.deepEqual([hike.done, hike.total], [before.done, before.total]); // the tally does not move
  await fails(call(khov, 'log_extra', { p_activity: 'Hike', p_category: 'physical', p_duration: 30, p_photo_path: `${khov}/x1.jpg` }), /already been used/);
  await setNow('2026-11-30T02:01:00Z');
  const read = await call(khov, 'log_extra', { p_activity: 'Reading', p_category: 'lifestyle', p_duration: 30, p_photo_path: `${khov}/x2.jpg` });
  const after = await khovRow(gilly);
  assert.deepEqual([after.done, after.total, after.extras], [before.done, before.total, 2]);
  assert.equal(await points(), pointsBefore); // extras never earn points
  const feed = (await call(gilly, 'get_feed', { p_limit: 2 })).items;
  assert.deepEqual(feed.map((i) => [i.activity, i.extra, i.category]), [['Reading', true, 'lifestyle'], ['Hike', true, 'physical']]);
  const mine = (await call(khov, 'get_member', { p_user: khov })).logs.filter((l) => l.extra);
  assert.deepEqual(mine.map((l) => [l.activity, l.note]), [['Hike', 'Dandenongs'], ['Reading', '']]);
  // Extras can be disputed like any session, and undone within 15 minutes.
  const d = await call(gilly, 'save_dispute', { p_kind: 'log', p_ref: hike.id, p_standing: 'seconded', p_grounds: 'Two hours, really?' });
  assert.match(d.subject_label, /^Khov: Hike \(extra\), 120 min, Mon 30 Nov/);
  await call(gilly, 'delete_dispute', { p_id: d.id });
  await call(khov, 'undo_log', { p_log_id: hike.id });
  await call(khov, 'undo_log', { p_log_id: read.id });
  assert.equal((await khovRow(khov)).extras, 0);
});

await test('profile pictures: your own uploaded photo, shown to the group', async () => {
  await fails(call(khov, 'set_avatar', { p_path: `${rad}/face.jpg` }), /not yours/);
  await fails(call(khov, 'set_avatar', { p_path: `${khov}/missing.jpg` }), /did not upload/);
  await asUser(khov, `insert into storage.objects (bucket_id, name) values ('proof', '${khov}/face.jpg')`);
  const s = await call(khov, 'set_avatar', { p_path: `${khov}/face.jpg` });
  assert.equal(s.me.avatar_path, `${khov}/face.jpg`);
  assert.equal((await call(rad, 'get_group')).members.find((m) => m.nickname === 'Khov').avatar_path, `${khov}/face.jpg`);
  assert.equal((await call(rad, 'get_feed', { p_limit: 1 })).items[0].avatar_path, `${khov}/face.jpg`);
  assert.equal((await call(rad, 'get_member', { p_user: khov })).avatar_path, `${khov}/face.jpg`);
  assert.equal((await call(rad, 'get_standings')).members.find((m) => m.nickname === 'Khov').avatar_path, `${khov}/face.jpg`);
  const l = await call(khov, 'log_extra', { p_activity: 'Walk', p_category: 'physical', p_duration: 30, p_photo_path: `${khov}/x3.jpg` });
  assert.equal(l.avatar_path, `${khov}/face.jpg`); // goes on the stamp
  await call(khov, 'undo_log', { p_log_id: l.id });
  assert.equal((await call(khov, 'set_avatar', { p_path: null })).me.avatar_path, null);
  // The Executive can set someone else's picture, from a photo the admin uploaded.
  await fails(call(rad, 'set_member_avatar', { p_user: gilly, p_path: `${rad}/face.jpg` }), /Only the Executive/);
  await fails(call(khov, 'set_member_avatar', { p_user: gilly, p_path: `${rad}/face.jpg` }), /not one you uploaded/);
  const list = await call(khov, 'set_member_avatar', { p_user: gilly, p_path: `${khov}/face.jpg` });
  assert.equal(list.find((x) => x.nickname === 'Gilly').avatar_path, `${khov}/face.jpg`);
  assert.equal((await call(gilly, 'get_state')).me.avatar_path, `${khov}/face.jpg`);
  await call(khov, 'set_member_avatar', { p_user: gilly, p_path: null });
  await db.query(`delete from storage.objects where name = '${khov}/face.jpg'`);
});

await test('goals carry over: the last Full Week, not after a week of doing nothing', async () => {
  await setNow('2026-12-07T23:00:00Z'); // Tue 8 Dec
  // Khov logged a session in the week of 30 Nov, so his last Full Week (9 Nov) is repeated.
  const full = (await call(khov, 'get_week', { p_week: '2026-11-09' })).goals.map((g) => `${g.activity} ${g.target}`);
  const w = await call(khov, 'get_week');
  assert.equal(w.week_start, '2026-12-07');
  assert.equal(w.carried, true);
  assert.equal(w.last_full_week, '2026-11-09');
  assert.deepEqual(w.goals.map((g) => `${g.activity} ${g.target}`), full);
  // Changing next week's goals early means nothing is carried into it.
  const n = await call(khov, 'save_goals', { p_week: '2026-12-14', p_goals: [{ activity: 'Run', category: 'physical', target: 4 }] });
  assert.equal(n.carried, false);
  await setNow('2026-12-14T23:00:00Z'); // Tue 15 Dec
  assert.deepEqual((await call(khov, 'get_week')).goals.map((g) => `${g.activity} ${g.target}`), ['Run 4']);
  // Nothing logged in the week of 14 Dec: nothing carries into the week of 21 Dec.
  await setNow('2026-12-21T23:00:00Z'); // Tue 22 Dec
  const c = await call(khov, 'get_week');
  assert.equal(c.goals.length, 0);
  assert.equal(c.late.fee, 10);
  // A paused member gets nothing carried.
  await call(khov, 'update_member', { p_user: later, p_patch: { active: false } });
  await setNow('2026-12-28T23:00:00Z');
  await call(khov, 'get_group');
  await call(khov, 'update_member', { p_user: later, p_patch: { active: true } });
  assert.equal((await call(later, 'get_week', { p_week: '2026-12-28' })).goals.length, 0);
});

await test('photo storage: own folder only, members only', async () => {
  await asUser(khov, `insert into storage.objects (bucket_id, name) values ('proof', '${khov}/z.jpg')`);
  await fails(asUser(khov, `insert into storage.objects (bucket_id, name) values ('proof', '${rad}/z.jpg')`), /row-level security/);
  await fails(asUser(stranger, `insert into storage.objects (bucket_id, name) values ('proof', '${stranger}/z.jpg')`), /row-level security/);
  assert.equal((await asUser(rad, `select name from storage.objects where bucket_id = 'proof'`)).length, 1);
  assert.equal((await asUser(stranger, `select name from storage.objects where bucket_id = 'proof'`)).length, 0);
});

await test('schema.sql can be run a second time without harm', async () => {
  const { readFileSync } = await import('node:fs');
  await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.equal((await call(khov, 'get_group')).members.length, 6);
  await fails(call(khov, 'streak', { p_user: khov }), /permission denied/);
});

// ---- ranks, badges, swaps and seasons. Points count from Mon 23 Nov 2026.
let rk;
const rkExtra = (name, cat, min) => call(rk, 'log_extra', { p_activity: name, p_category: cat, p_duration: min, p_photo_path: `${rk}/${name}-${Math.random()}.jpg` });
const logGoal = (uid, goal, tag) => call(uid, 'log_activity', { p_goal_id: goal, p_duration: 45, p_photo_path: `${uid}/${tag}-${Math.random()}.jpg` });
// Complete n weeks in a row (one goal, done once each), straight into the database.
const completeWeeks = (uid, from, n) => db.query(`with w as (select '${from}'::date + 7 * i as wk from generate_series(0, ${n - 1}) i),
  g as (insert into public.goals (user_id, week_start, activity, category, target) select '${uid}', wk, 'Bulk', 'physical', 1 from w returning id, week_start)
  insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, logged_at)
  select '${uid}', g.id, g.week_start, g.week_start, 30, '${uid}/bulk-' || g.id || '.jpg', g.week_start::timestamptz + interval '12 hours' from g`);

await test('ranks: 1 point per completed week since the start date', async () => {
  await setNow('2026-12-29T00:00:00Z'); // Tue 29 Dec, 11 am in Melbourne
  rk = await newUser('ranky@example.com');
  await call(rk, 'join_group', { p_code: 'NEWCODE1', p_nickname: 'Ranky', p_timezone: 'Australia/Melbourne' });
  let x = await call(rk, 'get_rewards');
  assert.deepEqual([x.season, x.season_start, x.season_end, x.rank, x.points], [1, '2026-11-23', '2027-02-21', 0, 0]);
  assert.deepEqual(x.style, { rank: 0, bar: 'forest', frame: 'none', tag: 'rank', tag_label: '' });
  // Extras never earn points.
  for (const n of ['Hike', 'Reading', 'Run0', 'Run1', 'Swim']) {
    const e = await rkExtra(n, n === 'Reading' ? 'lifestyle' : 'physical', 60);
    assert.deepEqual([e.rank_points, e.week_completed], [0, false]);
  }
  // Joined mid-week: 3 goals. The point comes with the session that finishes the week.
  let w = await call(rk, 'save_goals', { p_week: '2026-12-28', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] });
  let l;
  for (let i = 0; i < 3; i += 1) {
    await setNow(`2026-12-${29 + i}T01:00:00Z`); // one a day: a second gym the same day would not count
    l = await logGoal(rk, w.goals[0].id, 'g1');
  }
  assert.deepEqual([l.week_completed, l.rank_points, l.ranked_up], [true, 1, false]);
  // Weeks before the start date never count.
  await completeWeeks(rk, '2026-11-09', 2);
  assert.equal((await call(rk, 'get_rewards')).points, 1);
  // Next week: raise it to 4 before the lock, finish all 4: second point, Bronze.
  await setNow('2027-01-03T23:00:00Z'); // Mon 4 Jan, 10 am
  w = await call(rk, 'get_week');
  assert.equal(w.carried, true);
  w = await call(rk, 'save_goals', { p_week: '2027-01-04', p_goals: [{ id: w.goals[0].id, activity: 'Gym', category: 'physical', target: 4 }] });
  for (let i = 0; i < 4; i += 1) {
    await setNow(`2027-01-0${4 + i}T01:00:00Z`);
    l = await logGoal(rk, w.goals[0].id, 'g2');
  }
  assert.deepEqual([l.week_completed, l.rank_points, l.ranked_up, l.style.rank], [true, 2, true, 1]);
  // Rank shows across the app; the stamp style only to its owner.
  assert.equal((await call(khov, 'get_group')).members.find((m) => m.nickname === 'Ranky').rank, 1);
  assert.equal((await call(khov, 'get_feed', { p_limit: 1 })).items[0].rank, 1);
  const st = (await call(khov, 'get_standings')).members.find((m) => m.nickname === 'Ranky');
  assert.deepEqual([st.points, st.tier, st.streak], [2, 1, 2]);
  const seen = await call(khov, 'get_member', { p_user: rk });
  assert.deepEqual([seen.rank, seen.style], [1, null]);
  await fails(call(khov, 'rank_state', { p_user: rk }), /permission denied/);
});

await test('badges: sessions in a week, raised the bar, extras, streaks; no hours badge', async () => {
  const b = Object.fromEntries((await call(rk, 'get_rewards')).badges.map((x) => [x.key, x]));
  assert.equal(b.big_week, undefined);
  assert.equal(b.five_week.earned, true); // 8 sessions in the week of 28 Dec (extras count here)
  assert.equal(b.seven_week.earned, true);
  assert.deepEqual([b.ten_week.earned, b.ten_week.progress], [false, '4 of 10 this week']);
  assert.equal(b.extra_mile.earned, true); // 5 extras
  assert.equal(b.raised.earned, true); // 3 goals, then 4, all done
  assert.deepEqual([b.streak4.earned, b.streak4.progress], [false, '2 of 4 in a row']);
  assert.equal(b.done10.progress, '2 of 10 weeks');
});

await test('stamp style: only what your best rank has unlocked', async () => {
  await fails(call(rk, 'set_style', { p_bar: 'slate' }), /unlocks at Silver/);
  await fails(call(rk, 'set_style', { p_frame: 'corners' }), /unlocks at Silver/);
  await fails(call(rk, 'set_style', { p_bar: 'pink' }), /Unknown bar colour/);
  await fails(call(rk, 'set_style', { p_tag: 'ten_week' }), /not earned/);
  const x = await call(rk, 'set_style', { p_bar: 'ocean', p_tag: 'five_week' });
  assert.deepEqual(x.style, { rank: 1, bar: 'ocean', frame: 'none', tag: 'five_week', tag_label: '5 IN A WEEK' });
  const l = await rkExtra('Walk', 'physical', 30);
  assert.deepEqual([l.style.bar, l.style.tag_label], ['ocean', '5 IN A WEEK']);
  assert.equal((await call(rk, 'get_member', { p_user: rk })).style.bar, 'ocean'); // for sharing an old stamp again
});

await test('seasons: a new season keeps half your points, up to 9; unlocks stay', async () => {
  await completeWeeks(rk, '2027-01-11', 5); // 2 + 5 = 7 points: Gold
  const s1 = await call(rk, 'get_rewards');
  assert.deepEqual([s1.points, s1.rank], [7, 3]);
  await call(rk, 'set_style', { p_bar: 'royal', p_frame: 'corners' });
  await setNow('2027-02-21T23:00:00Z'); // Mon 22 Feb: season 2
  const s2 = await call(rk, 'get_rewards');
  assert.deepEqual([s2.season, s2.season_start, s2.carried, s2.earned, s2.points], [2, '2027-02-22', 3, 0, 3]);
  assert.deepEqual([s2.rank, s2.peak], [1, 3]); // back to Bronze, but Gold's unlocks stay
  assert.deepEqual([s2.style.rank, s2.style.bar, s2.style.frame], [1, 'royal', 'corners']);
  await completeWeeks(rk, '2027-02-22', 13); // a perfect season: 3 + 13 = 16, Diamond
  assert.equal((await call(rk, 'get_rewards')).rank, 5);
  await setNow('2027-05-23T23:00:00Z'); // Mon 24 May: season 3 starts with 8
  await completeWeeks(rk, '2027-05-24', 13); // 8 + 13 = 21: Champion
  const s3 = await call(rk, 'get_rewards');
  assert.deepEqual([s3.season, s3.carried, s3.points, s3.rank], [3, 8, 21, 6]);
  await setNow('2027-08-22T23:00:00Z'); // Mon 23 Aug: season 4 keeps 9 at most
  const s4 = await call(rk, 'get_rewards');
  assert.deepEqual([s4.season, s4.carried, s4.rank, s4.peak], [4, 9, 3, 6]);
  await call(rk, 'set_style', { p_frame: 'champion' });
  await fails(call(khov, 'update_settings', { p_patch: { season_keep_pct: 101 } }), /between 0 and 100/);
  await fails(call(khov, 'update_settings', { p_patch: { season_keep_points: -1 } }), /between 0 and 100/);
  await call(khov, 'update_settings', { p_patch: { season_keep_pct: 25 } });
  assert.equal((await call(rk, 'get_rewards')).keep_pct, 25);
  await call(khov, 'update_settings', { p_patch: { season_keep_pct: 50 } });
});

console.log(`\n${passed} checks passed${process.exitCode ? ', with failures above' : ''}.`);
