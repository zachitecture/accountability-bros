import React, { useEffect, useRef, useState } from 'react';
import { rpc } from '../api.js';
import { CATEGORY_LABEL, addDays, fmtDate, fmtDayTime, plural } from '../format.js';
import { ErrorNote, Head, Icon, Loading, useLoad } from '../ui.jsx';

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

const SWAP_QUICK = [['Swim', 'physical'], ['Run', 'physical'], ['Gym', 'physical'], ['Ride', 'physical'], ['Walk', 'physical'], ['Sport', 'physical']];

// After the lock: ask the Executive to swap one session of a goal for something else.
function SwapPanel({ goals }) {
  const load = useLoad(() => rpc('get_swaps'), []);
  const [open, setOpen] = useState(false);
  const [goal, setGoal] = useState('');
  const [name, setName] = useState('');
  const [cat, setCat] = useState('physical');
  const [note, setNote] = useState('');
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [sent, setSent] = useState(false);
  const mine = load.data?.mine || [];
  const waiting = (id) => mine.filter((s) => s.status === 'pending' && s.from_goal === id).length;
  const options = goals.filter((g) => g.target - g.done - waiting(g.id) > 0);
  const STATUS = { pending: 'Waiting for the Executive', approved: 'Approved', declined: 'Declined' };

  async function submit(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      load.setData(await rpc('request_swap', { p_goal: goal || (options[0] && options[0].id), p_activity: name, p_category: cat, p_note: note }));
      setOpen(false);
      setSent(true);
      setName('');
      setNote('');
      setGoal('');
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  async function cancel(s) {
    setError('');
    try { load.setData(await rpc('cancel_swap', { p_id: s.id })); } catch (err) { setError(err.message); }
  }

  return (
    <div className="stack">
      <div className="label">Swaps</div>
      {mine.map((s) => (
        <div key={s.id} className="card stack" style={{ gap: 6 }}>
          <div className="row between" style={{ alignItems: 'flex-start' }}>
            <span className="name" style={{ fontSize: 15 }}>1 {s.from_activity} → {s.to_activity}</span>
            <span className={`badge ${s.status === 'approved' ? 'gold-badge' : 'quiet'}`}>{STATUS[s.status]}</span>
          </div>
          {s.note ? <span className="small soft">{s.note}</span> : null}
          {s.decided_name ? <span className="tiny muted">{STATUS[s.status]} by {s.decided_name}</span> : null}
          {s.status === 'pending' ? <button type="button" className="link-btn" style={{ alignSelf: 'flex-start' }} onClick={() => cancel(s)}>Cancel swap</button> : null}
        </div>
      ))}
      {sent ? <div className="notice good" role="status">Sent to the Executive. Once it's approved, log the new activity.</div> : null}
      <ErrorNote>{error}</ErrorNote>
      {open ? (
        <form className="card stack-lg" onSubmit={submit}>
          <div className="field">
            <label className="label" htmlFor="swap-from">Swap one session of</label>
            <select id="swap-from" className="select" value={goal || (options[0] ? options[0].id : '')} onChange={(e) => setGoal(e.target.value)}>
              {options.map((g) => <option key={g.id} value={g.id}>{g.activity} ({g.target - g.done - waiting(g.id)} left)</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="swap-to">For</label>
            <input id="swap-to" className="input" maxLength={40} required placeholder="e.g. Swim" value={name} onChange={(e) => setName(e.target.value)} />
          </div>
          <div className="chips">
            {SWAP_QUICK.map(([a, c]) => (
              <button key={a} type="button" className={`chip${name === a ? ' on' : ''}`} aria-pressed={name === a} onClick={() => { setName(a); setCat(c); }}>{a}</button>
            ))}
          </div>
          <div className="field">
            <label className="label" htmlFor="swap-type">Type</label>
            <select id="swap-type" className="select" value={cat} onChange={(e) => setCat(e.target.value)}>
              {Object.entries(CATEGORY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
          </div>
          <div className="field">
            <label className="label" htmlFor="swap-note">Why (optional)</label>
            <input id="swap-note" className="input" maxLength={280} placeholder="e.g. Pool's open, the oval is flooded" value={note} onChange={(e) => setNote(e.target.value)} />
          </div>
          <button type="submit" className="btn primary" disabled={busy || !options.length}>{busy ? 'Sending…' : 'Ask the Executive'}</button>
          <button type="button" className="btn" onClick={() => setOpen(false)}>Cancel</button>
        </form>
      ) : (
        <button type="button" className="btn" disabled={!load.data || !options.length} onClick={() => { setOpen(true); setSent(false); }}>Swap a goal</button>
      )}
      <div className="small muted center">Goals are locked, so swaps need the Executive. Once a swap is approved, log the new activity.</div>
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

// userId + week are only passed when an admin edits another member's goals.
export default function Goals({ state, userId, week: fixedWeek }) {
  const forOther = Boolean(userId && userId !== state.me.id);
  const [which, setWhich] = useState(state.locked ? 'next' : 'this');
  const week = fixedWeek || (which === 'this' ? state.week_start : addDays(state.week_start, 7));
  const load = useLoad(() => rpc('get_week', { p_week: week, p_user: forOther ? userId : null }), [week, userId]);
  const [rows, setRows] = useState([]);
  const [reason, setReason] = useState('');
  const [showReason, setShowReason] = useState(false);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [preview, setPreview] = useState(false); // next week, nothing saved: showing what will carry over
  const nextKey = useRef(1);
  const data = load.data;

  useEffect(() => {
    if (!data) return;
    setRows(data.goals.map((g) => ({ ...g, key: g.id })));
    setReason(data.reason || '');
    setShowReason(Boolean(data.reason));
    setError('');
    setPreview(false);
    // Next week with nothing saved yet: show this week's goals, which carry over automatically.
    if (!forOther && !fixedWeek && data.goals.length === 0 && data.week_start === addDays(state.week_start, 7)) {
      let live = true;
      rpc('get_week', { p_week: state.week_start }).then((prev) => {
        if (!live || prev.goals.length === 0) return;
        setRows(prev.goals.map((g) => ({ key: `new-${nextKey.current++}`, activity: g.activity, category: g.category, target: g.target, done: 0 })));
        setPreview(true);
      }).catch(() => {});
      return () => { live = false; };
    }
    return undefined;
  }, [data]);

  const min = state.settings.min_goals;
  const minMinutes = state.settings.min_physical_minutes;
  const total = rows.reduce((n, r) => n + r.target, 0);
  const canEdit = Boolean(data) && (data.editable || forOther);
  const needsReason = !forOther && total < min && !(data && data.on_leave);

  function patch(key, change) {
    setSaved(false);
    setRows((rs) => rs.map((r) => (r.key === key ? { ...r, ...change } : r)));
  }
  function add(activity = '', category = 'physical') {
    setSaved(false);
    setRows((rs) => [...rs, { key: `new-${nextKey.current++}`, activity, category, target: 1, done: 0 }]);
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
      setRows(prev.goals.map((g) => ({ key: `new-${nextKey.current++}`, activity: g.activity, category: g.category, target: g.target, done: 0 })));
    } catch (e) {
      setError(e.message);
    }
  }

  async function save() {
    setError('');
    if (rows.some((r) => !r.activity.trim())) { setError('Give each goal a name.'); return; }
    if (needsReason && !reason.trim()) { setShowReason(true); setError(`That is under the minimum of ${min}. Add a reason for the lighter week.`); return; }
    setBusy(true);
    try {
      const res = await rpc('save_goals', {
        p_week: week,
        p_goals: rows.map((r) => ({ id: r.id || null, activity: r.activity.trim(), category: r.category, target: r.target })),
        p_reason: reason,
        p_user: forOther ? userId : null,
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
            <span>{forOther ? 'Changing this as the Executive. It applies even after the lock.' : lockText}</span>
          </div>

          {canEdit && !forOther && preview ? (
            <div className="notice good" role="status">
              These are this week's goals. They carry over automatically when the week starts, so you only need to save if you want something different.
            </div>
          ) : null}
          {canEdit && !forOther && data.carried ? (
            <div className="notice good" role="status">
              Carried over from last week. Nothing to do unless you want something different: change them before the lock.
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
                    <span className="sub">{HINT[r.category](minMinutes)}</span>
                  </div>
                  <span className="amount">{r.done} / {r.target}</span>
                </div>
              ))}
            </div>
          )}

          {data.on_leave ? (
            <div className="notice good" role="status">
              {forOther ? `${data.nickname} is` : 'You are'} on leave for this week ({data.leave_days} of 7 days). Goals are optional and no forfeit applies.
            </div>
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
              <ErrorNote>{error}</ErrorNote>
              {saved ? <div className="notice good" role="status">Saved. {forOther ? '' : 'You can keep changing these until the lock.'}</div> : null}
              <div className="stack push">
                <button type="button" className="btn primary" onClick={save} disabled={busy}>
                  <Icon name="lock" color="var(--accent-ink)" width={2.4} />
                  {busy ? 'Saving…' : `Save ${plural(total, 'goal')}`}
                </button>
                {forOther ? null : <div className="small muted center">After the lock, swaps need the Executive.</div>}
              </div>
            </>
          ) : (
            <>
              {data.reason ? <div className="card"><div className="label">Reason for a lighter week</div><div className="small soft">{data.reason}</div></div> : null}
              {week === state.week_start ? <SwapPanel goals={data.goals} /> : <div className="small muted center">After the lock, swaps need the Executive.</div>}
            </>
          )}
          {forOther ? null : <a className="btn" href="#/leave">Sick, injured or away? Take leave</a>}
        </>
      ) : null}
    </main>
  );
}
