import React, { useRef, useState } from 'react';
import { rpc, uploadProof } from '../api.js';
import { compressPhoto } from '../image.js';
import { addDays, fmtDate, plural } from '../format.js';
import { ErrorNote, Head, Icon, Loading, ProofThumb, useLoad } from '../ui.jsx';

export const LEAVE_NAME = {
  annual: 'Annual Leave',
  sick: 'Sick Leave',
  unpaid: 'Unpaid Leave',
  auto_unpaid: 'Unpaid Leave',
};

// What a week of leave means, in a sentence.
export function leaveSentence(kind, who = 'You are') {
  if (kind === 'auto_unpaid') return `${who} on Unpaid Leave this week, because nothing was declared two Mondays in a row. It ends when goals are set again.`;
  return `${who} on ${LEAVE_NAME[kind]}. No goals needed and no forfeit.`;
}

function range(l) {
  const weeks = l.by_week ? ` (${plural(l.weeks, 'week')})` : '';
  return l.start_date === l.end_date ? fmtDate(l.start_date) : `${fmtDate(l.start_date)} to ${fmtDate(l.end_date)}${weeks}`;
}

export function leaveStatus(l) {
  if (l.source === 'activated') return 'Activated after a missed Monday, for the late fee + $20.';
  if (l.status === 'pending') {
    return l.approved_until >= l.start_date
      ? `Approved to ${fmtDate(l.approved_until, false)}. The rest is waiting on the President or VP.`
      : 'Waiting on the President or VP.';
  }
  if (l.status === 'declined') return `Not approved past ${fmtDate(l.approved_until, false)}: those weeks are Unpaid Leave.`;
  if (!l.by_week) return 'Booked by the day, before the Terms changed.';
  return l.kind === 'unpaid' ? 'Beyond your Annual Leave. It can reduce your share of the Kitty.' : 'Approved';
}

function Stepper({ value, onChange, min = 1, max = 12, label }) {
  return (
    <div className="stepper">
      <button type="button" className="icon-btn" aria-label={`One fewer ${label}`} disabled={value <= min} onClick={() => onChange(value - 1)}>
        <Icon name="minus" size={18} width={2.6} />
      </button>
      <span className="count" aria-label={plural(value, label)}>{value}</span>
      <button type="button" className="icon-btn" aria-label={`One more ${label}`} disabled={value >= max} onClick={() => onChange(value + 1)}>
        <Icon name="plus" size={18} width={2.6} />
      </button>
    </div>
  );
}

// Upload a photo of a medical certificate. Only the member and the Executive can see it.
function CertificatePicker({ me, path, onPath, label = 'Add a medical certificate (photo)' }) {
  const ref = useRef(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  async function pick(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setBusy(true);
    try {
      onPath(await uploadProof(me, await compressPhoto(file)));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }
  return (
    <div className="stack" style={{ gap: 6 }}>
      <input ref={ref} className="sr" type="file" accept="image/*" onChange={pick} aria-label="Choose a photo of the certificate" tabIndex={-1} />
      {path ? (
        <div className="row" style={{ gap: 10 }}>
          <ProofThumb path={path} label="Medical certificate" />
          <span className="small soft grow">Certificate added. Only the President and VP see it.</span>
          <button type="button" className="link-btn" onClick={() => onPath(null)}>Remove</button>
        </div>
      ) : (
        <button type="button" className="btn dashed" disabled={busy} onClick={() => ref.current.click()}>
          <Icon name="camera" size={18} width={2} />{busy ? 'Uploading…' : label}
        </button>
      )}
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

export default function Leave({ state }) {
  const load = useLoad(() => rpc('get_leave'), []);
  const d = load.data;
  const [kind, setKind] = useState('sick');
  const [start, setStart] = useState(null); // a Monday; null means the default for the kind
  const [weeks, setWeeks] = useState(1);
  const [note, setNote] = useState('');
  const [cert, setCert] = useState(null);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const [done, setDone] = useState('');

  if (load.loading && !d) return <main className="screen"><Head eyebrow="Sick, injured or away" title="Leave" /><Loading /></main>;
  if (!d) return <main className="screen"><Head eyebrow="Sick, injured or away" title="Leave" /><ErrorNote onRetry={load.reload}>{load.error}</ErrorNote></main>;

  const thisMon = d.week_start;
  const nextMon = addDays(thisMon, 7);
  const firstMon = kind === 'sick' ? thisMon : nextMon;
  const startMon = start && start >= firstMon ? start : firstMon;
  const mondays = Array.from({ length: 12 }, (_, i) => addDays(firstMon, 7 * i));
  const startsNow = kind === 'sick' && startMon === thisMon;
  const lost = startsNow && !d.sick_now.ok;
  const onLeaveNow = startsNow && d.this_week.on_leave;

  // Sick Leave: the first week needs nothing, unless it carries on from Sick Leave the week before.
  const carriesOn = (startMon === thisMon && d.sick_last_week) || (startMon === nextMon && d.this_week.kind === 'sick');
  const freeWeeks = carriesOn ? 0 : 1;
  const needsOk = kind === 'sick' && weeks > freeWeeks;

  // Annual Leave: what is left in each calendar year, then Unpaid Leave.
  const left = { [d.annual.year]: d.annual.weeks - d.annual.used, [d.annual.next_year]: d.annual.weeks - d.annual.next_used };
  let annualWeeks = 0;
  let unpaidWeeks = 0;
  if (kind === 'annual') {
    const use = { ...left };
    for (let i = 0; i < weeks; i += 1) {
      const y = Number(addDays(startMon, 7 * i).slice(0, 4));
      if ((use[y] ?? d.annual.weeks) > 0) { annualWeeks += 1; use[y] = (use[y] ?? d.annual.weeks) - 1; } else unpaidWeeks += 1;
    }
  }

  function choose(k) {
    setKind(k);
    setStart(null);
    setWeeks(1);
    setDone('');
    setError('');
  }

  async function submit(e) {
    e.preventDefault();
    setError('');
    setDone('');
    setBusy(true);
    try {
      const res = await rpc('request_leave', { p_kind: kind, p_start: startMon, p_weeks: weeks, p_note: note, p_certificate: kind === 'sick' ? cert : null });
      load.setData(res);
      const mine = res.leaves.filter((l) => l.start_date >= startMon && l.start_date <= addDays(startMon, 7 * weeks - 1));
      const pending = mine.some((l) => l.status === 'pending');
      setDone(kind === 'annual'
        ? `Booked: ${[annualWeeks ? plural(annualWeeks, 'week') + ' of Annual Leave' : '', unpaidWeeks ? plural(unpaidWeeks, 'week') + ' of Unpaid Leave' : ''].filter(Boolean).join(' and ')}.`
        : pending ? 'Sick Leave recorded. The President or VP has been asked about the extra weeks.' : 'Sick Leave recorded and approved.');
      setNote('');
      setCert(null);
      setWeeks(1);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  async function act(fn, args, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError('');
    setDone('');
    try {
      load.setData(await rpc(fn, args));
    } catch (err) {
      setError(err.message);
    }
  }

  const thisKind = d.this_week.kind;
  const nextKind = d.next_week.kind;

  return (
    <main className="screen">
      <a className="back" href="#/goals"><Icon name="back" size={18} width={2.4} />Goals</a>
      <Head eyebrow="Sick, injured or away" title="Leave" />

      {thisKind ? <div className={`notice ${thisKind === 'auto_unpaid' ? 'error' : 'good'}`} role="status">This week: {leaveSentence(thisKind)}</div> : null}
      {nextKind ? <div className="notice good" role="status">Next week: you are on {LEAVE_NAME[nextKind]}.</div> : null}

      <form className="card stack-lg" onSubmit={submit}>
        <div className="name">Take leave</div>
        <div className="seg" role="group" aria-label="Type of leave">
          <button type="button" aria-pressed={kind === 'sick'} onClick={() => choose('sick')}>Sick or injured</button>
          <button type="button" aria-pressed={kind === 'annual'} onClick={() => choose('annual')}>Annual Leave</button>
        </div>

        {kind === 'annual' ? (
          <div className="small soft">
            You have {plural(Math.max(0, left[d.annual.year]), 'week')} of Annual Leave left in {d.annual.year}
            {d.annual.next_year !== d.annual.year ? ` and ${plural(Math.max(0, left[d.annual.next_year]), 'week')} in ${d.annual.next_year}` : ''}.
            It has to be booked before it starts, so the earliest is next week. It cannot be refused.
          </div>
        ) : (
          <div className="small soft">Can start this week, never in the past. One week needs nothing. Longer needs a medical certificate, or the President or VP to approve the extra weeks.</div>
        )}

        <div className="row between" style={{ alignItems: 'flex-end', gap: 12 }}>
          <div className="field grow">
            <label className="label" htmlFor="leave-start">Starting</label>
            <select id="leave-start" className="select" value={startMon} onChange={(e) => { setStart(e.target.value); setDone(''); }}>
              {mondays.map((m) => (
                <option key={m} value={m}>{m === thisMon ? 'This week' : m === nextMon ? 'Next week' : `Week of ${fmtDate(m, false)}`}</option>
              ))}
            </select>
          </div>
          <div className="field">
            <span className="label">Weeks</span>
            <Stepper value={weeks} onChange={(n) => { setWeeks(n); setDone(''); }} max={kind === 'annual' ? 12 : 12} label="week" />
          </div>
        </div>
        <div className="small soft">{fmtDate(startMon)} to {fmtDate(addDays(startMon, 7 * weeks - 1))}</div>

        {lost ? <div className="notice error" role="alert">{d.sick_now.text}</div> : null}
        {startsNow && !lost && !onLeaveNow ? <div className="row small" style={{ gap: 8 }}><Icon name="check" size={16} color="var(--accent)" width={2.6} />Your goals could still be done, so Sick Leave covers this whole week.</div> : null}
        {kind === 'annual' && unpaidWeeks > 0 ? (
          <div className="small soft">{plural(annualWeeks, 'week')} of Annual Leave, then {plural(unpaidWeeks, 'week')} of Unpaid Leave. Unpaid Leave can reduce your share of the Kitty.</div>
        ) : null}
        {needsOk ? (
          <div className="stack" style={{ gap: 8 }}>
            <div className="small soft">
              {carriesOn ? 'This carries on from Sick Leave the week before, so it counts as more than one week: ' : `The first week needs nothing. For ${weeks === 2 ? 'the second week' : `the other ${weeks - 1} weeks`}, `}
              add a medical certificate, or the President or VP approves them. If they decline, those weeks are Unpaid Leave.
            </div>
            <CertificatePicker me={state.me.id} path={cert} onPath={setCert} />
          </div>
        ) : null}

        <div className="field">
          <label className="label" htmlFor="leave-note">Note (optional)</label>
          <input id="leave-note" className="input" maxLength={280} placeholder={kind === 'sick' ? 'e.g. Flu, rolled ankle' : 'e.g. Away in Bali'} value={note} onChange={(e) => setNote(e.target.value)} />
        </div>

        <ErrorNote>{error}</ErrorNote>
        {done ? <div className="notice good" role="status">{done}</div> : null}
        <button type="submit" className="btn primary" disabled={busy || lost}>{busy ? 'Saving…' : kind === 'sick' ? 'Take Sick Leave' : 'Book Annual Leave'}</button>
      </form>

      <div className="stack">
        <div className="label">Your leave</div>
        {d.leaves.length === 0 ? <div className="card sub">No leave on record.</div> : null}
        {d.leaves.map((l) => {
          const canCancel = l.by_week && l.source !== 'activated' && l.state !== 'past';
          const upcoming = l.start_date > thisMon;
          const endsLater = l.end_date > addDays(thisMon, 6);
          return (
            <div key={l.id} className="card stack">
              <div className="row between" style={{ alignItems: 'flex-start' }}>
                <div className="stack" style={{ gap: 3 }}>
                  <span className="name" style={{ fontSize: 15 }}>{l.by_week ? LEAVE_NAME[l.kind] : l.kind === 'annual' ? 'Annual leave' : 'Sick or injury leave'}</span>
                  <span className="sub">{range(l)}</span>
                </div>
                <span className="badge quiet">{l.state === 'past' ? 'Finished' : l.state === 'current' ? 'Now' : 'Upcoming'}</span>
              </div>
              <div className="small soft">{leaveStatus(l)}{l.has_certificate ? ' Medical certificate added.' : ''}{l.note ? ` · ${l.note}` : ''}</div>
              <div className="actions">
                {l.kind === 'sick' && l.status === 'pending' ? (
                  <CertificatePicker me={state.me.id} path={null} label="Add a medical certificate"
                    onPath={(p) => p && act('add_certificate', { p_id: l.id, p_path: p })} />
                ) : null}
                {canCancel && upcoming ? <button type="button" className="btn small-btn" onClick={() => act('cancel_leave', { p_id: l.id }, 'Cancel this leave?')}>Cancel leave</button> : null}
                {canCancel && !upcoming && endsLater ? <button type="button" className="btn small-btn" onClick={() => act('cancel_leave', { p_id: l.id }, 'End this leave after this week?')}>End after this week</button> : null}
                {!l.by_week && l.state !== 'past' ? <button type="button" className="btn small-btn" onClick={() => act('cancel_leave', { p_id: l.id }, l.state === 'upcoming' ? 'Cancel this leave?' : 'End this leave today?')}>{l.state === 'upcoming' ? 'Cancel leave' : 'End leave today'}</button> : null}
              </div>
            </div>
          );
        })}
      </div>

      <div className="small muted center">
        Leave is taken in whole weeks, Monday to Sunday, and can't be backdated (Clause 19). Leave weeks need no goals, carry no forfeit and don't break your streak.
      </div>
    </main>
  );
}
