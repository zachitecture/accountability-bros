import React, { useEffect, useRef, useState } from 'react';
import { rpc } from '../api.js';
import { CATEGORY_LABEL, addDays, fmtDate, fmtDayTime, money, plural } from '../format.js';
import { ErrorNote, Head, Icon, Loading, useLoad } from '../ui.jsx';
import { leaveSentence } from './Leave.jsx';

const QUICK = [
  ['Gym', 'physical'], ['Run', 'physical'], ['Soccer training', 'physical'], ['Swim', 'physical'], ['Ride', 'physical'],
  ['Walk', 'physical'], ['Reading', 'lifestyle'], ['Meditation', 'lifestyle'], ['Stretching', 'recovery'],
];

const HINT = {
  physical: (min) => `Physical, over ${min} min each`,
  lifestyle: () => 'Lifestyle, a goal you set',
  recovery: () => 'Recovery, counted on its own',
};

function History({ history, total }) {
  const cols = [...history.map((h) => ({ n: h.declared, label: String(h.declared) })), { n: total, label: 'Now', now: true }];
  const max = Math.max(1, ...cols.map((c) => c.n));
  const text = `Goals declared over the last four weeks: ${history.map((h) => h.declared).join(', ')}. This week: ${total}.`;
  return (
    <div className="bars" role="img" aria-label={text}>
      {cols.map((c, i) => (
        <div key={i} className={`bar-col${c.now ? ' now' : ''}`}>
          <div className={`bar${c.now ? ' now' : ''}`} style={{ height: Math.round((c.n / max) * 42) }} />
          <div>{c.label}</div>
        </div>
      ))}
    </div>
  );
}

function compare(history, total) {
  const past = history.map((h) => h.declared).filter((n) => n > 0);
  if (past.length === 0) return 'First week on record';
  const avg = past.reduce((a, b) => a + b, 0) / past.length;
  const shown = Math.round(avg * 10) / 10;
  if (total < avg * 0.75) return `Lighter than your recent weeks (average ${shown})`;
  if (total > avg * 1.25) return `Heavier than your recent weeks (average ${shown})`;
  return 'In line with your recent weeks';
}

const SWAP_QUICK = [['Swim', 'physical'], ['Ride', 'physical'], ['Walk', 'physical'], ['Upper body', 'physical'], ['Mobility', 'recovery'], ['Stretching', 'recovery']];
const REQ_STATUS = { pending: 'Waiting for an answer', approved: 'Approved', declined: 'Declined' };

// After the lock: ask first for a swap (injury only, Clause 12) or a second session of the same
// activity today (Clause 15(a)).
function RequestsPanel({ goals }) {
  const load = useLoad(() => rpc('get_requests'), []);
  const [mode, setMode] = useState(''); // '', 'swap' or 'double'
  const [goal, setGoal] = useState('');
  const [name, setName] = useState('');
  const [cat, setCat] = useState('physical');
  const [injury, setInjury] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState('');
  const mine = load.data?.mine || [];
  const waiting = (id) => mine.filter((s) => s.kind === 'swap' && s.status === 'pending' && s.goal_id === id).length;
  const swappable = goals.filter((g) => g.target - g.done - waiting(g.id) > 0);
  const options = mode === 'swap' ? swappable : goals.filter((g) => !g.doubles && g.done < g.target);
  const chosen = options.find((g) => g.id === goal) || options[0] || null;

  function open(m) {
    setMode(m);
    setGoal('');
    setName('');
    setInjury('');
    setSent('');
    setError('');
  }
  async function submit(e) {
    e.preventDefault();
    if (!chosen) return;
    setError('');
    setBusy(true);
    try {
      load.setData(mode === 'swap'
        ? await rpc('request_swap', { p_goal: chosen.id, p_activity: name, p_category: cat, p_injury: injury })
        : await rpc('request_double', { p_goal: chosen.id, p_activity: chosen.generic ? name : null, p_note: injury }));
      setSent(mode === 'swap'
        ? 'Sent. Wait for it to be approved before you do the new activity: only then does it count.'
        : 'Sent. Once it is approved, a second session today counts.');
      setMode('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel(r) {
    setError('');
    try { load.setData(await rpc('cancel_request', { p_id: r.id })); } catch (err) { setError(err.message); }
  }

  return (
    <div className="stack">
      <div className="label">Swaps and double sessions</div>
      {mine.map((r) => (
        <div key={r.id} className="card stack" style={{ gap: 6 }}>
          <div className="row between" style={{ alignItems: 'flex-start' }}>
            <span className="name" style={{ fontSize: 15 }}>
              {r.kind === 'swap' ? `1 ${r.from_activity} → ${r.to_activity}` : `A second ${r.from_activity} on ${fmtDate(r.day)}`}
            </span>
            <span className={`badge ${r.status === 'approved' ? 'gold-badge' : 'quiet'}`}>{REQ_STATUS[r.status]}</span>
          </div>
          {r.reason ? <span className="small soft">{r.kind === 'swap' ? `Injury: ${r.reason}` : r.reason}</span> : null}
          {r.decided_name ? <span className="tiny muted">{REQ_STATUS[r.status]} by {r.decided_name}{r.decision_note ? `: ${r.decision_note}` : ''}</span> : null}
          {r.status === 'pending' ? <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => cancel(r)}>Cancel</button> : null}
        </div>
      ))}
      {sent ? <div className="notice good" role="status">{sent}</div> : null}
      <ErrorNote>{error}</ErrorNote>
      {mode ? (
        <form className="card stack-lg" onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="req-goal">{mode === 'swap' ? 'Swap one session of' : 'A second session today of'}</label>
            <select id="req-goal" className="select" value={chosen ? chosen.id : ''} onChange={(e) => setGoal(e.target.value)}>
              {options.map((g) => <option key={g.id} value={g.id}>{g.activity}{mode === 'swap' ? ` (${g.target - g.done - waiting(g.id)} left)` : ''}</option>)}
            </select>
          </div>
          {mode === 'swap' ? (
            <>
              <div className="field">
                <label className="label" htmlFor="req-injury">What's the injury?</label>
                <input id="req-injury" className="input" maxLength={280} required placeholder="e.g. Sore Achilles" value={injury} onChange={(e) => setInjury(e.target.value)} />
              </div>
              <div className="field">
                <label className="label" htmlFor="req-to">What you can do instead</label>
                <input id="req-to" className="input" maxLength={40} required placeholder="e.g. Swim" value={name} onChange={(e) => setName(e.target.value)} />
              </div>
              <div className="chips">
                {SWAP_QUICK.map(([a, c]) => (
                  <button key={a} type="button" className={`chip${name === a ? ' on' : ''}`} aria-pressed={name === a} onClick={() => { setName(a); setCat(c); }}>{a}</button>
                ))}
              </div>
              <div className="field">
                <label className="label" htmlFor="req-type">Type</label>
                <select id="req-type" className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
                  {Object.entries(CATEGORY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                </select>
              </div>
              <div className="tiny muted">It has to suit the injury and take similar effort.</div>
            </>
          ) : (
            <>
              {chosen && chosen.generic ? (
                <div className="field">
                  <label className="label" htmlFor="req-act">Which activity, twice?</label>
                  <input id="req-act" className="input" maxLength={40} required placeholder="e.g. Run" value={name} onChange={(e) => setName(e.target.value)} />
                </div>
              ) : null}
              <div className="field">
                <label className="label" htmlFor="req-why">Why (optional)</label>
                <input id="req-why" className="input" maxLength={280} placeholder="e.g. Club run tonight" value={injury} onChange={(e) => setInjury(e.target.value)} />
              </div>
            </>
          )}
          <button type="submit" className="btn primary" disabled={busy || !chosen}>{busy ? 'Sending…' : 'Ask the President or VP'}</button>
          <button type="button" className="btn" onClick={() => setMode('')}>Cancel</button>
        </form>
      ) : (
        <div className="actions">
          <button type="button" className="btn small-btn" disabled={!load.data || !swappable.length} onClick={() => open('swap')}>Injured? Ask to swap</button>
          <button type="button" className="btn small-btn" disabled={!load.data || !goals.some((g) => !g.doubles && g.done < g.target)} onClick={() => open('double')}>Twice today? Ask first</button>
        </div>
      )}
      <div className="small muted center">
        Goals are fixed for the week. A swap is only for an injury, and it only counts if the President or VP approves it before you do the new activity. No answer in 24 hours? The Attorney General can approve, then the Treasurer.
      </div>
    </div>
  );
}

// A deadline at midnight, said as the minute before: "Tue 17 Nov, 11:59 pm".
const endOf = (iso, tz) => fmtDayTime(new Date(new Date(iso).getTime() - 60000).toISOString(), tz);

// Missed Monday's deadline with nothing declared (Clauses 17(b) and 20(a)).
function LateDeclaration({ data, tz, onWeek }) {
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const late = data.late;
  async function run(label, fn, args, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError('');
    setBusy(label);
    try { onWeek(await rpc(fn, args)); } catch (err) { setError(err.message); } finally { setBusy(''); }
  }
  return (
    <div className="card stack">
      <div className="name" style={{ fontSize: 15 }}>You missed Monday's deadline</div>
      <div className="small soft">
        Declaring now costs a {money(late.fee)} late fee. It is $10 until {endOf(late.fee_24_until, tz)}, $20 until {endOf(late.fee_72_until, tz)}, then $50.
      </div>
      {data.last_full_week ? (
        <div className="stack" style={{ gap: 6 }}>
          <div className="small">
            Or repeat your last Full Week (week of {fmtDate(data.last_full_week, false)}) for no fee: {data.last_full_goals.map((g) => `${g.activity} x${g.target}`).join(', ')}.
          </div>
          <button type="button" className="btn primary" disabled={Boolean(busy)} onClick={() => run('Repeating…', 'repeat_full_week', {})}>{busy === 'Repeating…' ? busy : 'Repeat my last Full Week (no fee)'}</button>
        </div>
      ) : null}
      {late.can_activate ? (
        <button type="button" className="btn" disabled={Boolean(busy)}
          onClick={() => run('Saving…', 'activate_unpaid', {}, `Take this week as Unpaid Leave? That is ${money(late.activation_total)} (the late fee + $20), and it can reduce your share of the Kitty.`)}>
          Take this week as Unpaid Leave ({money(late.activation_total)})
        </button>
      ) : null}
      <div className="tiny muted">Or set new goals below{late.can_activate ? '' : '. Unpaid Leave can no longer be taken for this week'}.</div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

// userId + week are only passed when an admin edits another member's goals.
export default function Goals({ state, userId, week: fixedWeek }) {
  const forOther = Boolean(userId && userId !== state.me.id);
  const [which, setWhich] = useState(state.locked && !state.missed ? 'next' : 'this');
  const week = fixedWeek || (which === 'this' ? state.week_start : addDays(state.week_start, 7));
  const load = useLoad(() => rpc('get_week', { p_week: week, p_user: forOther ? userId : null }), [week, userId]);
  const [rows, setRows] = useState([]);
  const [reason, setReason] = useState('');
  const [showReason, setShowReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(false); // next week, nothing saved: showing what will carry over
  const [fix, setFix] = useState(''); // an admin's reason for changing someone else's goals
  const nextKey = useRef(1);
  const data = load.data;

  useEffect(() => {
    if (!data) return;
    setRows(data.goals.map((g) => ({ ...g, key: g.id })));
    setReason(data.reason || '');
    setShowReason(Boolean(data.reason));
    setError('');
    setPreview(false);
    // Next week with nothing saved yet: show the last Full Week, which is repeated automatically.
    if (!forOther && !fixedWeek && data.goals.length === 0 && data.week_start === addDays(state.week_start, 7) && data.last_full_goals.length) {
      setRows(data.last_full_goals.map((g) => ({ key: `new-${nextKey.current++}`, activity: g.activity, category: g.category, target: g.target, generic: g.generic, doubles: g.doubles, done: 0 })));
      setPreview(true);
    }
    return undefined;
  }, [data]);

  const min = state.settings.min_goals;
  const minMinutes = state.settings.min_physical_minutes;
  const total = rows.reduce((n, r) => n + r.target, 0);
  const lateNow = Boolean(data && data.late) && !forOther;
  const canEdit = Boolean(data) && (data.editable || forOther || lateNow);
  const needsReason = !forOther && total < min && !(data && data.on_leave);

  function patch(key, change) {
    setSaved(false);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }
  function add(activity = '', category = 'physical') {
    setSaved(false);
    setRows((rs) => [...rs, { key: `new-${nextKey.current++}`, activity, category, target: 1, generic: false, doubles: false, done: 0 }]);
  }
  function remove(key) {
    setSaved(false);
    setRows((rs) => rs.filter((r) => r.key !== key));
  }

  async function copyLastWeek() {
    setError('');
    try {
      const prev = await rpc('get_week', { p_week: addDays(week, -7), p_user: forOther ? userId : null });
      if (prev.goals.length === 0) { setError('There were no goals in the week before.'); return; }
      setRows(prev.goals.map((g) => ({ key: `new-${nextKey.current++}`, activity: g.activity, category: g.category, target: g.target, generic: g.generic, doubles: g.doubles, done: 0 })));
    } catch (e) {
      setError(e.message);
    }
  }

  async function save() {
    setError('');
    if (rows.some((r) => !r.activity.trim())) { setError('Give each goal a name.'); return; }
    if (needsReason && !reason.trim()) { setShowReason(true); setError(`That is under the minimum of ${min}. Add a reason for the lighter week.`); return; }
    if (forOther && fix.trim().length < 5) { setError('Say what technical fault this fixes.'); return; }
    if (lateNow && !window.confirm(`Declare these goals now? A ${money(data.late.fee)} late fee goes in the Kitty.`)) return;
    setBusy(true);
    try {
      const res = await rpc('save_goals', {
        p_week: week,
        p_goals: rows.map((r) => ({ id: r.id || null, activity: r.activity.trim(), category: r.category, target: r.target, generic: Boolean(r.generic), doubles: Boolean(r.doubles) })),
        p_reason: reason,
        p_user: forOther ? userId : null,
        p_fix_reason: forOther ? fix : null,
      });
      load.setData(res);
      setSaved(true);
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy(false);
    }
  }

  let lockText = `Locks ${fmtDate(week)} at 11:59 pm`;
  if (week === state.week_start) {
    if (state.locked) lockText = 'Locked since Monday 11:59 pm';
    else if (state.grace) lockText = `You joined mid-week, so you can set this week's goals until ${fmtDayTime(state.edit_until, state.me.timezone)}`;
    else lockText = 'Locks Monday at 11:59 pm';
  }

  return (
    <main className="screen">
      {forOther ? <a className="back" href={`#/member/${userId}`}><Icon name="back" size={18} width={2.4} />Back</a> : null}
      <Head eyebrow={`Week of ${fmtDate(week)}`} title={forOther && data ? `${data.nickname}'s goals` : 'Declare your week'} />

      {fixedWeek ? null : (
        <div className="seg" role="group" aria-label="Which week">
          <button type="button" aria-pressed={which === 'this'} onClick={() => { setWhich('this'); setSaved(false); }}>This week</button>
          <button type="button" aria-pressed={which === 'next'} onClick={() => { setWhich('next'); setSaved(false); }}>Next week</button>
        </div>
      )}

      {load.loading && !data ? <Loading /> : null}
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>

      {data ? (
        <>
          <div className="row small soft" style={{ gap: 8 }}>
            <Icon name={canEdit && !forOther ? 'clock' : 'lock'} size={16} />
            <span>{forOther ? 'Fixing a technical fault as the Executive. The reason goes on their record.' : lockText}</span>
          </div>

          {lateNow ? <LateDeclaration data={data} tz={state.me.timezone} onWeek={load.setData} /> : null}
          {!forOther && data.leave_kind === 'auto_unpaid' && week === state.week_start ? (
            <div className="notice error" role="status">
              {leaveSentence('auto_unpaid')} Set next week's goals to come back.
              <div style={{ marginTop: 8 }}><button type="button" className="btn small-btn" onClick={() => setWhich('next')}>Set next week's goals</button></div>
            </div>
          ) : null}

          {canEdit && !forOther && preview ? (
            <div className="notice good" role="status">
              These are your last Full Week's goals. If you log at least one session this week, they are repeated automatically, so you only need to save if you want something different.
            </div>
          ) : null}
          {canEdit && !forOther && data.carried ? (
            <div className="notice good" role="status">
              Repeated from your last Full Week. Nothing to do unless you want something different: change them before the lock.
            </div>
          ) : null}

          {canEdit ? (
            <>
              <div className="stack">
                <div className="row between">
                  <div className="label">{forOther ? 'Goals' : 'Your goals'}</div>
                  <div className="small muted">Minimum {min}</div>
                </div>
                {rows.map((r) => (
                  <div key={r.key} className="card goal-edit">
                    <div className="row">
                      <div className="field grow">
                        <label className="sr" htmlFor={`name-${r.key}`}>Goal name</label>
                        <input id={`name-${r.key}`} className="input" placeholder="Activity, e.g. Gym" maxLength={40} value={r.activity}
                          onChange={(e) => patch(r.key, { activity: e.target.value })} />
                      </div>
                      <button type="button" className="icon-btn" aria-label={`Remove ${r.activity || 'this goal'}`} disabled={r.done > 0} onClick={() => remove(r.key)}>
                        <Icon name="trash" size={18} />
                      </button>
                    </div>
                    <div className="row between">
                      <div className="field grow">
                        <label className="sr" htmlFor={`type-${r.key}`}>Type</label>
                        <select id={`type-${r.key}`} className="select" value={r.category} onChange={(e) => patch(r.key, { category: e.target.value })}>
                          {Object.entries(CATEGORY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
                        </select>
                      </div>
                      <div className="stepper">
                        <button type="button" className="icon-btn" aria-label={`One fewer ${r.activity || 'of this goal'}`} disabled={r.target <= Math.max(1, r.done)} onClick={() => patch(r.key, { target: r.target - 1 })}>
                          <Icon name="minus" size={18} width={2.6} />
                        </button>
                        <span className="count" aria-label={`${r.target} times`}>{r.target}</span>
                        <button type="button" className="icon-btn" aria-label={`One more ${r.activity || 'of this goal'}`} disabled={r.target >= 14} onClick={() => patch(r.key, { target: r.target + 1 })}>
                          <Icon name="plus" size={18} width={2.6} />
                        </button>
                      </div>
                    </div>
                    <div className="tiny muted">{HINT[r.category](minMinutes)}{r.done > 0 ? ` · ${r.done} already logged` : ''}</div>
                    <label className="check tiny">
                      <input type="checkbox" checked={Boolean(r.generic)} onChange={(e) => patch(r.key, { generic: e.target.checked })} />
                      General goal: any activity of this kind counts (e.g. Cardio)
                    </label>
                    {lateNow || forOther ? null : (
                      <label className="check tiny">
                        <input type="checkbox" checked={Boolean(r.doubles)} onChange={(e) => patch(r.key, { doubles: e.target.checked })} />
                        My plan has two of these on some days
                      </label>
                    )}
                  </div>
                ))}
                <button type="button" className="btn dashed" onClick={() => add()}>
                  <Icon name="plus" size={16} width={2.6} />Add a goal
                </button>
              </div>

              <div className="stack">
                <div className="label">Quick add</div>
                <div className="chips">
                  {QUICK.filter(([a]) => !rows.some((r) => r.activity.trim().toLowerCase() === a.toLowerCase())).map(([a, c]) => (
                    <button key={a} type="button" className="chip" onClick={() => add(a, c)}>{a}</button>
                  ))}
                </div>
                {rows.length === 0 ? <button type="button" className="btn" onClick={copyLastWeek}>Use last week's goals</button> : null}
              </div>
            </>
          ) : (
            <div className="stack">
              <div className="label">Goals</div>
              {rows.length === 0 ? <div className="card sub">Nothing was declared for this week.</div> : null}
              {rows.map((r) => (
                <div key={r.key} className="card row between">
                  <div className="stack" style={{ gap: 3 }}>
                    <span className="name">{r.activity}</span>
                    <span className="sub">{HINT[r.category](minMinutes)}{r.generic ? ' · general goal' : ''}{r.doubles ? ' · doubles declared' : ''}</span>
                  </div>
                  <span className="amount">{r.done} / {r.target}</span>
                </div>
              ))}
            </div>
          )}

          {data.on_leave && data.leave_kind !== 'auto_unpaid' ? (
            <div className="notice good" role="status">{leaveSentence(data.leave_kind, forOther ? `${data.nickname} is` : 'You are')}</div>
          ) : null}

          <div className="card row between" style={{ alignItems: 'flex-end' }}>
            <div className="stack" style={{ gap: 6 }}>
              <div className="total-num">{plural(total, 'goal')}</div>
              <div className="small soft">{compare(data.history, total)}</div>
            </div>
            <History history={data.history} total={total} />
          </div>

          {canEdit ? (
            <>
              {showReason || needsReason ? (
                <div className="field">
                  <label className="label" htmlFor="reason">Reason for a lighter week</label>
                  <textarea id="reason" className="textarea" maxLength={280} placeholder="Recovery, injury, tapering or another real commitment" value={reason}
                    onChange={(e) => { setReason(e.target.value); setSaved(false); }} />
                  <div className="tiny muted">The group can see this. Sandbagging can be challenged.</div>
                </div>
              ) : (
                <button type="button" className="btn" onClick={() => setShowReason(true)}>Lighter week? Add a reason</button>
              )}
              {forOther ? (
                <div className="field">
                  <label className="label" htmlFor="fix">What technical fault does this fix?</label>
                  <textarea id="fix" className="textarea" maxLength={500} placeholder="e.g. Their goals did not save on Monday because of an app error" value={fix}
                    onChange={(e) => { setFix(e.target.value); setSaved(false); }} />
                  <div className="tiny muted">Everyone sees this on {data.nickname}'s record (Clause 14). Swaps go through the swap request instead.</div>
                </div>
              ) : null}
              <ErrorNote>{error}</ErrorNote>
              {saved ? <div className="notice good" role="status">Saved. {forOther || lateNow ? '' : 'You can keep changing these until the lock.'}</div> : null}
              <div className="stack push">
                <button type="button" className="btn primary" onClick={save} disabled={busy}>
                  <Icon name="lock" color="var(--accent-ink)" width={2.4} />
                  {busy ? 'Saving…' : lateNow ? `Declare ${plural(total, 'goal')} (${money(data.late.fee)} late fee)` : `Save ${plural(total, 'goal')}`}
                </button>
              </div>
            </>
          ) : (
            <>
              {data.reason ? <div className="card"><div className="label">Reason for a lighter week</div><div className="small soft">{data.reason}</div></div> : null}
              {!forOther && week === state.week_start && rows.length > 0 && !data.on_leave ? <RequestsPanel goals={data.goals} /> : null}
            </>
          )}
          {forOther ? null : <a className="btn" href="#/leave">Sick, injured or away? Take leave</a>}
        </>
      ) : null}
    </main>
  );
}
