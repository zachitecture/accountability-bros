// Checks the rules from the Terms of Reference effective 30 November 2026, by running the real
// schema.sql in a local Postgres: forfeits and the weekly cap, missed Mondays, leave, swaps and
// double-ups, and disputes. Run with: npm run test:rules
import assert from 'node:assert/strict';
import { createDb } from './harness.mjs';

const { db, call, newUser, setNow } = await createDb();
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
// Melbourne local time (UTC+11 over summer).
const mel = (s) => new Date(`${s.replace(' ', 'T')}:00+11:00`).toISOString();
const at = (s) => setNow(mel(s));

// A finished Full Week straight into the database: 3 gym sessions on 3 different days.
async function fullWeek(uid, week, done = 3) {
  await db.query(`with g as (insert into public.goals (user_id, week_start, activity, category, target)
      values ('${uid}', '${week}', 'Gym', 'physical', 3) returning id)
    insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, logged_at)
    select '${uid}', g.id, '${week}', '${week}'::date + i, 45, '${uid}/h-' || g.id || '-' || i || '.jpg',
           ('${week}'::date + i)::timestamptz + interval '1 hour'
    from g, generate_series(0, ${done - 1}) i`);
}
// Complete whatever goals a member has for a week, one session a day.
async function finishWeek(uid, week) {
  await db.query(`insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, logged_at)
    select '${uid}', g.id, '${week}', '${week}'::date + i, 45, '${uid}/f-' || g.id || '-' || i || '.jpg',
           ('${week}'::date + i)::timestamptz + interval '1 hour'
    from public.goals g, generate_series(0, 13) i
    where g.user_id = '${uid}' and g.week_start = '${week}' and i < g.target`);
}
const kitty = (uid = rad) => call(uid, 'get_kitty');
const entry = async (uid, kind, week) => (await kitty()).entries.find((e) => e.user_id === uid && e.kind === kind && (!week || e.week_start === week));

// ---------------------------------------------------------------- members
await at('2026-11-23 10:00'); // Mon 23 Nov
const names = ['Gilly', 'Khov', 'Manny', 'Vlad', 'Rad', 'Sean', 'Joel', 'Izak', 'Ojas', 'Sauce', 'Kip', 'Maher', 'Dija', 'Wes', 'Dub'];
const id = {};
for (const n of names) id[n] = await newUser(`${n.toLowerCase()}@example.com`);
const { Gilly: gilly, Khov: khov, Manny: manny, Vlad: vlad, Rad: rad, Sean: sean, Joel: joel, Izak: izak, Ojas: ojas,
  Sauce: sauce, Kip: kip, Maher: maher, Dija: dija, Wes: wes, Dub: dub } = id;

await test('offices: President and VP, Ombudsman, Attorney General, Treasurer', async () => {
  await call(gilly, 'join_group', { p_code: '', p_nickname: 'Gilly', p_timezone: 'Australia/Melbourne' });
  const code = (await call(gilly, 'get_admin_settings')).join_code;
  for (const n of names.slice(1)) await call(id[n], 'join_group', { p_code: code, p_nickname: n, p_timezone: 'Australia/Melbourne' });
  await call(gilly, 'update_member', { p_user: khov, p_patch: { is_admin: true, title: 'Vice President' } });
  await call(gilly, 'update_member', { p_user: manny, p_patch: { is_ombudsman: true } });
  await call(gilly, 'update_member', { p_user: vlad, p_patch: { is_attorney: true } });
  await call(gilly, 'update_member', { p_user: rad, p_patch: { is_treasurer: true, can_manage_kitty: true } });
  const s = await call(rad, 'get_state');
  assert.deepEqual([s.me.is_treasurer, s.me.can_manage_kitty, s.me.is_admin], [true, true, false]);
  // The Terms' amounts, and the one-off update of the old defaults.
  assert.deepEqual([s.settings.dispute_fee, s.settings.min_physical_minutes, s.settings.forfeit_amount, s.settings.weekly_cap],
    [10, 20, 50, 50]);
  // The officers are booked on leave for the whole test, so their own weeks stay out of the way.
  for (const o of [gilly, khov, manny, vlad, rad]) {
    await db.query(`insert into public.leave_requests (user_id, kind, by_week, start_date, end_date, approved_until, status)
      values ('${o}', 'annual', true, '2026-11-30', '2027-02-28', '2027-02-28', 'approved')`);
  }
});

// ---------------------------------------------------------------- week of 23 Nov: some history
await fullWeek(sean, '2026-11-23');
await fullWeek(kip, '2026-11-23');
await fullWeek(maher, '2026-11-23');
await fullWeek(dija, '2026-11-23');
await fullWeek(joel, '2026-11-23', 1); // declared 3, did 1: not a Full Week
await fullWeek(izak, '2026-11-23', 1);
await fullWeek(ojas, '2026-11-23', 1);
await fullWeek(sauce, '2026-11-23', 0); // declared, then did nothing

await test('carry-over repeats the last Full Week, unless the member did nothing last week', async () => {
  await at('2026-11-30 09:00'); // Mon 30 Nov, before the lock
  const s = await call(sean, 'get_week');
  assert.equal(s.carried, true);
  assert.deepEqual(s.goals.map((g) => `${g.activity} ${g.target}`), ['Gym 3']);
  assert.equal((await call(joel, 'get_week')).goals.length, 0); // no Full Week to repeat
  assert.equal((await call(sauce, 'get_week')).goals.length, 0); // did nothing last week
  assert.equal((await call(joel, 'get_week')).late, null); // the deadline has not passed yet
});

await test('missed Monday: the late fee follows the app\'s clock (Clause 17(b))', async () => {
  await at('2026-12-01 20:00'); // Tue 1 Dec, 20 hours late
  const w = await call(joel, 'get_week');
  assert.deepEqual([w.late.fee, w.late.can_activate, w.late.activation_total], [10, true, 30]);
  // The Ombudsman's check-in list.
  await fails(call(sean, 'get_checkins'), /Ombudsman/);
  const c = await call(manny, 'get_checkins');
  assert.deepEqual(c.late.map((x) => `${x.nickname} ${x.fee}`).sort(), ['Dub 10', 'Izak 10', 'Joel 10', 'Ojas 10', 'Sauce 10', 'Wes 10']);
  await fails(call(joel, 'save_goals', { p_week: '2026-11-30', p_goals: [] }), /at least one/);
  const d = await call(joel, 'save_goals', { p_week: '2026-11-30', p_goals: [{ activity: 'Gym', category: 'physical', target: 3, doubles: true }] });
  assert.equal(d.goals[0].doubles, false); // double sessions only count if declared on time
  assert.equal(d.late, null);
  const e = await entry(joel, 'late_declaration', '2026-11-30');
  assert.deepEqual([e.amount, e.status], [10, 'owed']);
  assert.match(e.note, /^Late declaration, made Tue 8:00 pm/);
  await call(joel, 'log_activity', { p_goal_id: d.goals[0].id, p_duration: 45, p_photo_path: `${joel}/a.jpg` });
  // Once declared, the goals are locked again.
  await fails(call(joel, 'save_goals', { p_week: '2026-11-30', p_goals: [{ activity: 'Gym', category: 'physical', target: 4 }] }), /locked/);
});

await test('missed Monday: Unpaid Leave for the late fee + $20, only within 72 hours (Clause 20(a))', async () => {
  await at('2026-12-03 10:00'); // Thu 3 Dec, 58 hours late
  await fails(call(sean, 'activate_unpaid'), /already declared/);
  const w = await call(izak, 'activate_unpaid');
  assert.deepEqual([w.leave_kind, w.on_leave, w.late], ['unpaid', true, null]);
  assert.equal((await entry(izak, 'activation', '2026-11-30')).amount, 40);
  await fails(call(izak, 'activate_unpaid'), /already on leave/);
  await fails(call(izak, 'cancel_leave', { p_id: (await call(izak, 'get_leave')).leaves[0].id }), /cannot be cancelled/);
  await at('2026-12-04 09:00'); // Fri 4 Dec, 81 hours late
  const o = await call(ojas, 'get_week');
  assert.deepEqual([o.late.fee, o.late.can_activate], [50, false]);
  await fails(call(ojas, 'activate_unpaid'), /72 hours/);
  await call(ojas, 'save_goals', { p_week: '2026-11-30', p_goals: [{ activity: 'Walk', category: 'physical', target: 3 }] });
  assert.equal((await entry(ojas, 'late_declaration', '2026-11-30')).amount, 50);
  await finishWeek(sean, '2026-11-30');
});

await test('forfeits: a flat $50, with late fees counted toward a $50 weekly cap (Clause 17)', async () => {
  await at('2026-12-07 10:00'); // Mon 7 Dec
  const k = await kitty();
  // A week before the Terms keeps the earlier rules' amount: $5 x 15 Eligible Members (Clause 32(b)).
  const old = k.misses.find((m) => m.nickname === 'Joel' && m.week_start === '2026-11-23');
  assert.deepEqual([old.amount, old.why], [75, 'Missed goals, under the rules before 30 Nov ($5 x 15 members)']);
  assert.equal(k.forfeit_amount, 50);
  const row = (n) => k.misses.find((m) => m.nickname === n && m.week_start === '2026-11-30');
  // Joel: missed goals $50, but $10 of the week's $50 was already charged as a late fee.
  assert.deepEqual([row('Joel').amount, row('Joel').why], [40, 'Missed goals $50, less $10 already charged (capped at $50 a week)']);
  // Sauce never declared: the $50 late fee. Kip's carried goals were not done: $50.
  assert.deepEqual([row('Sauce').amount, row('Sauce').why], [50, 'Nothing declared: late declaration fee']);
  assert.equal(row('Kip').amount, 50);
  // Ojas already has the $50 late fee: the cap is reached. Izak was on Unpaid Leave. Sean finished.
  assert.equal(row('Ojas'), undefined);
  assert.equal(row('Izak'), undefined);
  assert.equal(row('Sean'), undefined);
  const k2 = await call(rad, 'issue_forfeit', { p_user: joel, p_week: '2026-11-30' });
  const f = k2.entries.find((e) => e.user_id === joel && e.kind === 'forfeit');
  assert.deepEqual([f.amount, f.note, f.due_date], [40, 'Missed goals $50, less $10 already charged (capped at $50 a week)', '2026-12-17']);
  await call(rad, 'issue_forfeit', { p_user: kip, p_week: '2026-11-30' });
  await call(rad, 'issue_forfeit', { p_user: sauce, p_week: '2026-11-30' });
  await fails(call(rad, 'issue_forfeit', { p_user: ojas, p_week: '2026-11-30' }), /nothing to issue/);
  await fails(call(rad, 'issue_forfeit', { p_user: izak, p_week: '2026-11-30' }), /on leave/);
  // Nothing carries over after a week of doing nothing.
  assert.equal((await call(kip, 'get_week')).goals.length, 0);
});

await test('automatic Unpaid Leave: still nothing declared by the next Monday (Clause 20(b))', async () => {
  assert.equal((await call(sauce, 'get_state')).leave_kind, null); // Monday: there is still time
  await at('2026-12-08 01:00'); // Tue 8 Dec, just after the lock
  const s = await call(sauce, 'get_state');
  assert.equal(s.leave_kind, 'auto_unpaid');
  await fails(call(sauce, 'save_goals', { p_week: '2026-12-07', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] }), /Unpaid Leave this week/);
  await fails(call(sauce, 'repeat_full_week'), /Unpaid Leave this week/);
  const c = await call(manny, 'get_checkins');
  // Wes and Dub have declared nothing since they joined on 23 Nov. Missed weeks only count from the
  // week the Terms took effect (30 Nov), so they are on Unpaid Leave from 7 Dec too.
  assert.deepEqual(c.auto_unpaid.map((x) => `${x.nickname} ${x.since}`), ['Dub 2026-12-07', 'Sauce 2026-12-07', 'Wes 2026-12-07']);
  assert.equal(c.late.some((x) => x.nickname === 'Sauce'), false);
  // It ends when they declare: next week.
  await call(sauce, 'save_goals', { p_week: '2026-12-14', p_goals: [{ activity: 'Gym', category: 'physical', target: 3 }] });
  await at('2026-12-15 01:00');
  assert.equal((await call(sauce, 'get_state')).leave_kind, null);
  assert.equal((await call(sauce, 'get_week', { p_week: '2026-12-07' })).leave_kind, 'auto_unpaid');
  await at('2026-12-08 01:00');
});

await test('missed Monday: repeating the last Full Week costs nothing', async () => {
  const w = await call(kip, 'get_week');
  assert.deepEqual([w.late.fee, w.last_full_week], [10, '2026-11-23']);
  const r = await call(kip, 'repeat_full_week');
  assert.deepEqual(r.goals.map((g) => `${g.activity} ${g.target}`), ['Gym 3']);
  assert.equal(await entry(kip, 'late_declaration', '2026-12-07'), undefined);
  await fails(call(kip, 'repeat_full_week'), /already have goals/);
  await fails(call(joel, 'repeat_full_week'), /no Full Week/);
  await call(kip, 'log_activity', { p_goal_id: r.goals[0].id, p_duration: 45, p_photo_path: `${kip}/r1.jpg` });
});

// ---------------------------------------------------------------- leave
await fullWeek(maher, '2026-11-30');
await fullWeek(dija, '2026-11-30');

await test('Sick Leave covers the week only if what is left could still be done (Clause 19(b))', async () => {
  await at('2026-12-09 10:00'); // Wed 9 Dec: Gym 3 to do, 5 days left
  const l = await call(dija, 'get_leave');
  assert.deepEqual([l.sick_now.ok, l.sick_now.days_left], [true, 5]);
  await fails(call(dija, 'request_leave', { p_kind: 'sick', p_start: '2026-11-30', p_weeks: 1 }), /backdated/);
  await fails(call(dija, 'request_leave', { p_kind: 'sick', p_start: '2026-12-08', p_weeks: 1 }), /Monday/);
  const d = await call(dija, 'request_leave', { p_kind: 'sick', p_start: '2026-12-07', p_weeks: 1, p_note: 'Flu' });
  assert.deepEqual([d.this_week.kind, d.leaves[0].status, d.leaves[0].weeks], ['sick', 'approved', 1]);
  assert.equal((await call(dija, 'get_week')).on_leave, true);
  await at('2026-12-12 09:00'); // Sat 12 Dec: Gym 3 to do, 2 days left
  const m = await call(maher, 'get_leave');
  assert.equal(m.sick_now.ok, false);
  assert.match(m.sick_now.text, /^3 Gym still to do with 2 days left/);
  await fails(call(maher, 'request_leave', { p_kind: 'sick', p_start: '2026-12-07', p_weeks: 1 }), /already lost/);
});

await test('Sick Leave beyond one week: a certificate, or the President or VP; declined weeks are Unpaid (Clause 19(b))', async () => {
  // Maher: 3 weeks from next week. The first is fine, the other two wait for the Executive.
  let m = await call(maher, 'request_leave', { p_kind: 'sick', p_start: '2026-12-14', p_weeks: 3, p_note: 'Knee surgery' });
  assert.deepEqual([m.leaves[0].status, m.leaves[0].approved_until, m.next_week.kind], ['pending', '2026-12-20', 'sick']);
  await fails(call(sean, 'decide_leave', { p_id: m.leaves[0].id, p_approve: false }), /Executive/);
  const pending = (await call(gilly, 'get_leave')).pending;
  assert.deepEqual(pending.map((x) => x.nickname), ['Maher']);
  await call(gilly, 'decide_leave', { p_id: m.leaves[0].id, p_approve: false });
  m = await call(maher, 'get_leave');
  const kinds = m.leaves.map((x) => `${x.kind} ${x.start_date} ${x.end_date} ${x.status}`).sort();
  assert.deepEqual(kinds, ['sick 2026-12-14 2027-01-03 declined', 'unpaid 2026-12-21 2027-01-03 approved']);
  await db.query(`select 1`);
  assert.equal((await call(maher, 'get_week', { p_week: '2026-12-14' })).leave_kind, 'sick');
  // A week of Sick Leave straight after another is already "more than one week".
  const d = await call(dija, 'request_leave', { p_kind: 'sick', p_start: '2026-12-14', p_weeks: 1 });
  assert.deepEqual([d.leaves[0].status, d.next_week.on_leave], ['pending', false]);
  await call(khov, 'decide_leave', { p_id: d.leaves[0].id, p_approve: true });
  assert.equal((await call(dija, 'get_leave')).next_week.kind, 'sick');
  // With a medical certificate it is approved straight away, or as soon as one is added.
  await fails(call(ojas, 'request_leave', { p_kind: 'sick', p_start: '2026-12-14', p_weeks: 2, p_certificate: `${ojas}/cert.jpg` }), /did not upload/);
  await db.query(`insert into storage.objects (bucket_id, name) values ('proof', '${ojas}/cert.jpg'), ('proof', '${joel}/cert.jpg')`);
  const o = await call(ojas, 'request_leave', { p_kind: 'sick', p_start: '2026-12-14', p_weeks: 2, p_certificate: `${ojas}/cert.jpg` });
  assert.deepEqual([o.leaves[0].status, o.leaves[0].has_certificate, o.leaves[0].certificate_path], ['approved', true, `${ojas}/cert.jpg`]);
  assert.equal((await call(gilly, 'get_leave')).all.find((x) => x.nickname === 'Ojas').certificate_path, `${ojas}/cert.jpg`);
  assert.equal((await call(sean, 'get_leave')).all.length, 0); // only the Executive sees everyone's leave
  let j = await call(joel, 'request_leave', { p_kind: 'sick', p_start: '2026-12-21', p_weeks: 2 });
  assert.equal(j.leaves[0].status, 'pending');
  j = await call(joel, 'add_certificate', { p_id: j.leaves[0].id, p_path: `${joel}/cert.jpg` });
  assert.deepEqual([j.leaves[0].status, j.leaves[0].approved_until], ['approved', '2027-01-03']);
  // Nobody decides their own leave.
  await call(gilly, 'update_member', { p_user: kip, p_patch: { is_admin: true } });
  const k = await call(kip, 'request_leave', { p_kind: 'sick', p_start: '2026-12-14', p_weeks: 2 });
  await fails(call(kip, 'decide_leave', { p_id: k.leaves[0].id, p_approve: true }), /your own leave/);
  await call(gilly, 'update_member', { p_user: kip, p_patch: { is_admin: false } });
  await call(kip, 'cancel_leave', { p_id: k.leaves[0].id });
});

await test('Annual Leave: booked before it starts, whole weeks, 4 a year, then Unpaid (Clause 19(a))', async () => {
  await fails(call(sean, 'request_leave', { p_kind: 'annual', p_start: '2026-12-07', p_weeks: 1 }), /next week/);
  await call(gilly, 'update_settings', { p_patch: { annual_leave_weeks: 2 } });
  const s = await call(sean, 'request_leave', { p_kind: 'annual', p_start: '2026-12-14', p_weeks: 3, p_note: 'Bali' });
  const kinds = s.leaves.map((x) => `${x.kind} ${x.start_date} ${x.end_date}`).sort();
  assert.deepEqual(kinds, ['annual 2026-12-14 2026-12-27', 'unpaid 2026-12-28 2027-01-03']);
  assert.deepEqual([s.annual.year, s.annual.weeks, s.annual.used], [2026, 2, 2]);
  await call(gilly, 'update_settings', { p_patch: { annual_leave_weeks: 4 } });
  await fails(call(sean, 'request_leave', { p_kind: 'sick', p_start: '2026-12-21', p_weeks: 1 }), /already have leave in the week of 21 Dec/);
  // Cancel the upcoming Unpaid part; end the Annual Leave after its first week.
  await call(sean, 'cancel_leave', { p_id: s.leaves.find((x) => x.kind === 'unpaid').id });
  await at('2026-12-15 10:00'); // Tue 15 Dec
  const g = await call(gilly, 'get_group');
  assert.equal(g.members.find((x) => x.nickname === 'Sean').leave_kind, 'annual');
  const e = await call(sean, 'cancel_leave', { p_id: (await call(sean, 'get_leave')).leaves.find((x) => x.kind === 'annual').id });
  assert.deepEqual(e.leaves.map((x) => `${x.kind} ${x.end_date}`), ['annual 2026-12-20']);
  await fails(call(sean, 'cancel_leave', { p_id: e.leaves[0].id }), /finishes by the end of this week/);
  // Leave weeks are not in the Kitty's list of weeks to decide.
  await at('2026-12-21 10:00');
  const k = await kitty();
  assert.equal(k.misses.some((m) => ['Sean', 'Dija', 'Maher', 'Ojas'].includes(m.nickname) && m.week_start === '2026-12-14'), false);
  await at('2026-12-15 10:00');
});

// ---------------------------------------------------------------- disputes (Clause 23)
let kipLog;
await test('disputes: own forfeit costs $10 and waits for it; then mediation, report and verdict', async () => {
  await at('2026-12-15 10:00'); // Tue 15 Dec
  const f = await entry(joel, 'forfeit', '2026-11-30');
  let d = await call(joel, 'save_dispute', { p_kind: 'forfeit', p_ref: f.id, p_grounds: 'The app lost two of my sessions.' });
  assert.deepEqual([d.fee_type, d.needs_fee, new Date(d.deadline).toISOString()], ['own', true, mel('2026-12-21 00:00')]);
  d = await call(joel, 'lodge_dispute', { p_id: d.id });
  assert.deepEqual([d.status, d.fee, d.fee_status], ['fee', 10, 'owed']);
  assert.equal((await call(joel, 'list_disputes')).disputes.find((x) => x.id === d.id).needs_me, 'Pay the fee');
  assert.equal((await entry(joel, 'forfeit', '2026-11-30')).on_hold, false); // no effect until the fee is paid
  await fails(call(manny, 'report_dispute', { p_id: d.id, p_note: 'Too early' }), /not in mediation/);
  await call(rad, 'set_paid', { p_id: (await kitty()).entries.find((e) => e.user_id === joel && e.is_dispute_fee).id, p_paid: true });
  d = await call(manny, 'get_dispute', { p_id: d.id });
  assert.deepEqual([d.status, d.reviewer_name, d.can_mediate], ['mediation', 'Manny', true]);
  assert.equal((await entry(joel, 'forfeit', '2026-11-30')).on_hold, true); // not due while disputed (23(g))
  assert.equal((await call(manny, 'list_disputes')).disputes.find((x) => x.id === d.id).needs_me, 'Review and mediate');
  await fails(call(vlad, 'report_dispute', { p_id: d.id, p_note: 'Not mine' }), /reviewing this dispute/);
  d = await call(manny, 'report_dispute', { p_id: d.id, p_note: 'App logs show two uploads failed. Recommend upholding.' });
  assert.deepEqual([d.status, d.stage], ['decision', 'exec']);
  await fails(call(vlad, 'decide_dispute', { p_id: d.id, p_uphold: true, p_note: 'Yes' }), /not your turn/);
  await fails(call(joel, 'decide_dispute', { p_id: d.id, p_uphold: true, p_note: 'Yes' }), /part of this dispute/);
  assert.equal((await call(khov, 'list_disputes')).disputes.find((x) => x.id === d.id).needs_me, 'Give the verdict');
  d = await call(gilly, 'decide_dispute', { p_id: d.id, p_uphold: true, p_note: 'Upheld on the Ombudsman\'s findings.' });
  assert.deepEqual([d.status, d.decided_how, d.fee_status], ['upheld', 'officer', 'refunded']);
  assert.equal((await entry(joel, 'forfeit', '2026-11-30')).status, 'waived');
});

await test('disputes: someone else failing to comply is free; the verdict passes down every 24 hours, then a vote', async () => {
  kipLog = (await call(sean, 'get_member', { p_user: kip, p_week: '2026-12-07' })).logs[0].id;
  let d = await call(sean, 'save_dispute', { p_kind: 'log', p_ref: kipLog, p_standing: 'seconded', p_seconder: ojas,
    p_grounds: 'That photo is from a different gym, months ago.' });
  assert.deepEqual([d.fee_type, d.needs_fee], ['other', false]);
  d = await call(sean, 'lodge_dispute', { p_id: d.id });
  d = await call(ojas, 'second_dispute', { p_id: d.id, p_accept: true });
  assert.deepEqual([d.status, d.fee_status], ['mediation', null]); // no fee: straight to the Ombudsman
  await at('2026-12-15 11:00');
  d = await call(manny, 'report_dispute', { p_id: d.id, p_note: 'Could not agree. The photo metadata is unclear.' });
  await at('2026-12-16 11:30'); // 24.5 hours: the Attorney General's turn
  assert.equal((await call(vlad, 'get_dispute', { p_id: d.id })).stage, 'ag');
  await fails(call(gilly, 'decide_dispute', { p_id: d.id, p_uphold: true, p_note: 'Late' }), /not your turn/);
  assert.equal((await call(vlad, 'get_dispute', { p_id: d.id })).can_decide, true);
  await at('2026-12-17 11:30'); // the Treasurer's turn
  assert.deepEqual([(await call(rad, 'get_dispute', { p_id: d.id })).can_decide, (await call(vlad, 'get_dispute', { p_id: d.id })).can_decide], [true, false]);
  await at('2026-12-18 11:30'); // nobody decided: a weighted vote, with the Attorney General as returning officer
  d = await call(vlad, 'get_dispute', { p_id: d.id });
  assert.deepEqual([d.stage, d.can_record_vote, d.can_decide], ['vote', true, false]);
  await fails(call(manny, 'record_vote', { p_id: d.id, p_uphold: true, p_note: 'x' }), /returning officer/);
  d = await call(vlad, 'record_vote', { p_id: d.id, p_uphold: true, p_note: 'Upheld, 12 points of 19.' });
  assert.deepEqual([d.status, d.decided_how], ['upheld', 'vote']);
  const m = await call(gilly, 'get_member', { p_user: kip, p_week: '2026-12-07' });
  assert.equal(m.logs.length, 0); // the session is removed
  assert.equal(m.changes[0].reason, 'Dispute upheld');
});

await test('disputes: an agreement reducing a forfeit is recorded by the Attorney General and confirmed by the Executive', async () => {
  await at('2026-12-18 12:00'); // Fri 18 Dec
  const f = await entry(kip, 'forfeit', '2026-11-30');
  let d = await call(kip, 'save_dispute', { p_kind: 'forfeit', p_ref: f.id, p_grounds: 'I was sick that week but forgot to book it.' });
  d = await call(kip, 'lodge_dispute', { p_id: d.id });
  await call(rad, 'set_paid', { p_id: (await kitty()).entries.find((e) => e.user_id === kip && e.is_dispute_fee).id, p_paid: true });
  await fails(call(manny, 'record_agreement', { p_id: d.id, p_text: 'Up to $60', p_amount: 60 }), /reduced or be waived/);
  d = await call(manny, 'record_agreement', { p_id: d.id, p_text: 'Reduced to $20: he was sick, but booked nothing.', p_amount: 20, p_refund: false });
  assert.deepEqual([d.status, d.needs_confirm, d.recorded_at], ['agreed', true, null]);
  d = await call(vlad, 'record_dispute_agreement', { p_id: d.id });
  assert.equal(d.status, 'agreed'); // still needs the Executive, because it reduces a forfeit
  await fails(call(kip, 'confirm_agreement', { p_id: d.id }), /Only the Executive/);
  d = await call(khov, 'confirm_agreement', { p_id: d.id });
  assert.equal(d.status, 'resolved');
  const after = await entry(kip, 'forfeit', '2026-11-30');
  assert.deepEqual([after.amount, after.status, after.due_date], [20, 'owed', '2026-12-28']);
  assert.equal(d.fee_status, 'paid'); // the agreement did not refund the fee
});

await test('disputes: dismissed forfeits fall due again; frivolous ones are dismissed with the fee kept', async () => {
  const f = await entry(sauce, 'forfeit', '2026-11-30');
  let d = await call(sauce, 'save_dispute', { p_kind: 'forfeit', p_ref: f.id, p_grounds: 'I should not owe anything for that week.' });
  d = await call(sauce, 'lodge_dispute', { p_id: d.id });
  await call(rad, 'set_paid', { p_id: (await kitty()).entries.find((e) => e.user_id === sauce && e.is_dispute_fee).id, p_paid: true });
  d = await call(manny, 'report_dispute', { p_id: d.id, p_note: 'He declared nothing at all. Recommend dismissing.' });
  d = await call(khov, 'decide_dispute', { p_id: d.id, p_uphold: false, p_note: 'Nothing was declared.' });
  assert.deepEqual([d.status, d.fee_status], ['dismissed', 'paid']);
  assert.equal((await entry(sauce, 'forfeit', '2026-11-30')).due_date, '2026-12-28');
  // Something else: say when it happened, and whether it is your own matter.
  let x = await call(izak, 'save_dispute', { p_kind: 'other', p_grounds: 'The Kitty should pay for my protein.' });
  await fails(call(izak, 'lodge_dispute', { p_id: x.id }), /when the decision or event happened/);
  x = await call(izak, 'save_dispute', { p_id: x.id, p_grounds: x.grounds, p_ref_date: '2026-12-17', p_fee_type: 'own' });
  x = await call(izak, 'lodge_dispute', { p_id: x.id });
  assert.equal(x.status, 'fee');
  await fails(call(sean, 'dismiss_dispute', { p_id: x.id, p_note: 'No' }), /Only the Executive/);
  x = await call(gilly, 'dismiss_dispute', { p_id: x.id, p_note: 'Frivolous.' });
  assert.deepEqual([x.status, x.decided_how, x.fee_status], ['dismissed', 'frivolous', 'owed']);
});

await test('disputes: lodge by the end of the following Sunday; withdrawing before paying waives the fee', async () => {
  let d = await call(sean, 'save_dispute', { p_kind: 'other', p_grounds: 'The Treasurer spent the Kitty without telling us.', p_ref_date: '2026-12-02' });
  assert.equal(d.past_deadline, true); // week of 30 Nov: closed at the end of Sun 13 Dec
  await fails(call(sean, 'lodge_dispute', { p_id: d.id }), /end of the Sunday of the week after, and this one closed on Sun 13 Dec/);
  d = await call(sean, 'save_dispute', { p_id: d.id, p_grounds: d.grounds, p_ref_date: '2026-12-16', p_fee_type: 'own' });
  d = await call(sean, 'lodge_dispute', { p_id: d.id });
  d = await call(sean, 'withdraw_dispute', { p_id: d.id });
  assert.deepEqual([d.status, d.fee_status], ['withdrawn', 'waived']);
});

await test('disputes: a dispute about the Ombudsman\'s own notice is reviewed by the Attorney General (Clause 23(e))', async () => {
  let d = await call(joel, 'save_dispute', { p_kind: 'other', p_grounds: 'Manny\'s check-in quoted the wrong fee.', p_ref_date: '2026-12-15',
    p_fee_type: 'other', p_about_ombudsman: true });
  d = await call(joel, 'lodge_dispute', { p_id: d.id });
  assert.deepEqual([d.status, d.reviewer_name], ['mediation', 'Vlad']);
  await fails(call(manny, 'report_dispute', { p_id: d.id, p_note: 'It was right' }), /reviewing this dispute/);
  // The Attorney General's own agreement needs no separate recording.
  d = await call(vlad, 'record_agreement', { p_id: d.id, p_text: 'Manny will resend the check-in.' });
  assert.equal(d.status, 'resolved');
});

// ---------------------------------------------------------------- swaps and double-ups
await test('double-ups: the same activity twice in a day counts once, unless declared or approved first (Clause 15(a))', async () => {
  await at('2027-01-11 10:00'); // Mon 11 Jan, before the lock
  const w = await call(wes, 'save_goals', { p_week: '2027-01-11', p_goals: [
    { activity: 'Run', category: 'physical', target: 3 },
    { activity: 'Cardio', category: 'physical', target: 2, generic: true },
    { activity: 'Gym', category: 'physical', target: 2, doubles: true }] });
  const g = Object.fromEntries(w.goals.map((x) => [x.activity, x]));
  assert.deepEqual([g.Cardio.generic, g.Gym.doubles], [true, true]);
  await at('2027-01-12 07:00'); // Tue 12 Jan
  let n = 0;
  const log = (goal, extra = {}) => call(wes, 'log_activity', { p_goal_id: goal, p_duration: 40, p_photo_path: `${wes}/${n += 1}.jpg`, ...extra });
  assert.equal((await log(g.Run.id)).extra, false);
  let second = await log(g.Run.id);
  assert.deepEqual([second.extra, second.flag_same_day, second.done], [true, true, 1]);
  // Ask first, and once it is approved the second run counts.
  const r = await call(wes, 'request_double', { p_goal: g.Run.id, p_note: 'Club run tonight' });
  await fails(call(wes, 'request_double', { p_goal: g.Run.id }), /already asked/);
  await fails(call(wes, 'request_double', { p_goal: g.Gym.id }), /declared double sessions/);
  await call(khov, 'decide_request', { p_id: r.mine[0].id, p_approve: true });
  second = await log(g.Run.id);
  assert.deepEqual([second.extra, second.double_ok, second.done], [false, true, 2]);
  assert.equal((await log(g.Run.id)).extra, true); // a third does not count
  // Declared on Monday: two gym sessions the same day both count.
  assert.equal((await log(g.Gym.id)).extra, false);
  const gym2 = await log(g.Gym.id);
  assert.deepEqual([gym2.extra, gym2.double_ok, gym2.done], [false, true, 4]);
});

await test('general goals: say what you did; different activities each count the same day', async () => {
  const w = await call(wes, 'get_week');
  const cardio = w.goals.find((x) => x.activity === 'Cardio');
  let n = 100;
  const log = (activity) => call(wes, 'log_activity', { p_goal_id: cardio.id, p_duration: 40, p_photo_path: `${wes}/${n += 1}.jpg`, p_activity: activity });
  await fails(log(''), /Say what you did/);
  const run = await log('Run'); // a run already counted today
  assert.deepEqual([run.extra, run.activity], [true, 'Run']);
  const swim = await log('Swim');
  assert.deepEqual([swim.extra, swim.activity], [false, 'Swim (Cardio)']);
  const ride = await log('Ride');
  assert.equal(ride.extra, false);
  assert.equal((await call(wes, 'get_week')).goals.find((x) => x.activity === 'Cardio').done, 2);
  const m = await call(sean, 'get_member', { p_user: wes });
  assert.ok(m.logs.some((l) => l.activity === 'Swim (Cardio)'));
});

await test('swaps: only for an injury, approved first, by the President or VP, then the AG, then the Treasurer (Clause 12)', async () => {
  await at('2027-01-11 10:00');
  const w = await call(dub, 'save_goals', { p_week: '2027-01-11', p_goals: [{ activity: 'Run', category: 'physical', target: 3 }] });
  const run = w.goals[0].id;
  await fails(call(dub, 'request_swap', { p_goal: run, p_activity: 'Swim', p_category: 'physical', p_injury: 'Sore' }), /not locked yet/);
  await at('2027-01-12 09:00'); // Tue 12 Jan
  await fails(call(dub, 'request_swap', { p_goal: run, p_activity: 'Swim', p_category: 'physical', p_injury: '' }), /injury/);
  let r = await call(dub, 'request_swap', { p_goal: run, p_activity: 'Swim', p_category: 'physical', p_injury: 'Sore Achilles' });
  r = await call(dub, 'request_swap', { p_goal: run, p_activity: 'Bike', p_category: 'physical', p_injury: 'Sore Achilles' });
  r = await call(dub, 'request_swap', { p_goal: run, p_activity: 'Mobility', p_category: 'recovery', p_injury: 'Sore Achilles' });
  await fails(call(dub, 'request_swap', { p_goal: run, p_activity: 'Walk', p_category: 'physical', p_injury: 'Sore' }), /waiting on a swap/);
  const { Swim: swim, Bike: bike, Mobility: mob } = Object.fromEntries(r.mine.map((x) => [x.to_activity, x]));
  await fails(call(dub, 'decide_request', { p_id: swim.id, p_approve: true }), /your own request/);
  await fails(call(vlad, 'decide_request', { p_id: swim.id, p_approve: true }), /President or VP decides first/);
  await fails(call(rad, 'decide_request', { p_id: swim.id, p_approve: true }), /President or VP decides first/);
  assert.deepEqual((await call(khov, 'get_requests')).waiting.map((x) => x.to_activity).sort(), ['Bike', 'Mobility', 'Swim']);
  await call(khov, 'decide_request', { p_id: swim.id, p_approve: true, p_note: 'Fine, easy on it' });
  let g = await call(dub, 'get_week');
  assert.deepEqual(g.goals.map((x) => `${x.activity} ${x.target}`), ['Run 2', 'Swim 1']);
  const s = await call(dub, 'log_activity', { p_goal_id: g.goals[1].id, p_duration: 30, p_photo_path: `${dub}/swim.jpg` });
  assert.deepEqual([s.extra, s.done, s.total], [false, 1, 3]);
  await at('2027-01-13 09:30'); // 24.5 hours: the Attorney General can now
  assert.equal((await call(vlad, 'get_requests')).waiting.find((x) => x.id === bike.id).can_decide, true);
  await fails(call(rad, 'decide_request', { p_id: bike.id, p_approve: true }), /President or VP decides first/);
  await call(vlad, 'decide_request', { p_id: bike.id, p_approve: true });
  await at('2027-01-14 09:30'); // 48.5 hours: the Treasurer can too
  await call(rad, 'decide_request', { p_id: mob.id, p_approve: true });
  g = await call(dub, 'get_week');
  assert.deepEqual(g.goals.map((x) => `${x.activity} ${x.target}`), ['Swim 1', 'Bike 1', 'Mobility 1']); // Run is gone
  // Approved swaps are on the record for anyone to see, and to dispute.
  const m = await call(sean, 'get_member', { p_user: dub });
  assert.deepEqual(m.requests.map((x) => `${x.from_activity}>${x.to_activity} ${x.decided_name} ${x.reason}`).sort(),
    ['Run>Bike Vlad Sore Achilles', 'Run>Mobility Rad Sore Achilles', 'Run>Swim Khov Sore Achilles']);
  // Declined: nothing changes.
  const d = await call(dub, 'request_double', { p_goal: g.goals[0].id });
  await call(gilly, 'decide_request', { p_id: d.mine[0].id, p_approve: false, p_note: 'One swim a day is plenty' });
  assert.equal((await call(dub, 'get_requests')).mine[0].status, 'declined');
});

await test('the setup script runs again without harm, and the new helpers stay private', async () => {
  const { readFileSync } = await import('node:fs');
  await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.equal((await call(gilly, 'get_admin_settings')).dispute_fee, 10);
  await call(gilly, 'update_settings', { p_patch: { dispute_fee: 12 } });
  await db.exec(readFileSync(new URL('../supabase/schema.sql', import.meta.url), 'utf8'));
  assert.equal((await call(gilly, 'get_admin_settings')).dispute_fee, 12); // a later change is not undone
  for (const fn of ['week_charge', 'auto_unpaid', 'can_approve', 'close_dispute', 'sick_check']) {
    await fails(call(sean, fn, {}), /permission denied|does not exist/);
  }
  await fails(call(sean, 'note_change', { p_user: sean, p_week: null, p_what: 'x', p_reason: 'y', p_by: sean }), /permission denied/);
});

console.log(`\n${passed} checks passed${process.exitCode ? ', with failures above' : ''}.`);
