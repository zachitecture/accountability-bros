import React, { useEffect, useRef, useState } from 'react';
import { rpc, supabase, uploadProof } from '../api.js';
import { squarePhoto } from '../image.js';
import { fmtDate, fmtDayTime, money, plural } from '../format.js';
import { Avatar, ErrorNote, Head, Loading, ProofThumb, useLoad } from '../ui.jsx';
import { LEAVE_NAME, leaveStatus } from './Leave.jsx';

// An admin setting another member's profile picture.
function MemberPicture({ m, meId, onSaved }) {
  const fileRef = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  async function run(label, fn) {
    setError('');
    setBusy(label);
    try { onSaved(await fn()); } catch (err) { setError(err.message); } finally { setBusy(''); }
  }
  function pick(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    run('Uploading…', async () => {
      const path = await uploadProof(meId, await squarePhoto(file));
      return rpc('set_member_avatar', { p_user: m.id, p_path: path });
    });
  }
  return (
    <div className="stack">
      <div className="row" style={{ gap: 12 }}>
        <Avatar path={m.avatar_path} name={m.nickname} size={56} />
        <div className="actions">
          <input ref={fileRef} className="sr" type="file" accept="image/*" onChange={pick} aria-label={`Choose a profile picture for ${m.nickname}`} tabIndex={-1} />
          <button type="button" className="btn small-btn" disabled={Boolean(busy)} onClick={() => fileRef.current.click()}>{busy || (m.avatar_path ? 'Change picture' : 'Add a picture')}</button>
          {m.avatar_path ? <button type="button" className="btn small-btn" disabled={Boolean(busy)} onClick={() => run('Removing…', () => rpc('set_member_avatar', { p_user: m.id, p_path: null }))}>Remove</button> : null}
        </div>
      </div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

// Profile picture: shown in the group, the feed and on your stamps.
function ProfilePicture({ state, onState }) {
  const fileRef = useRef(null);
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const has = Boolean(state.me.avatar_path);

  async function pick(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setBusy('Uploading…');
    try {
      const blob = await squarePhoto(file);
      const path = await uploadProof(state.me.id, blob);
      onState(await rpc('set_avatar', { p_path: path }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }
  async function remove() {
    setError('');
    setBusy('Removing…');
    try {
      onState(await rpc('set_avatar', { p_path: null }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  return (
    <div className="stack">
      <div className="row" style={{ gap: 14 }}>
        <Avatar path={state.me.avatar_path} name={state.me.nickname} size={72} />
        <div className="stack grow" style={{ gap: 6 }}>
          <span className="label">Profile picture</span>
          <span className="small soft">Shown in the group, the feed and on your stamps. The middle of the photo is used.</span>
        </div>
      </div>
      <input ref={fileRef} className="sr" type="file" accept="image/*" onChange={pick} aria-label="Choose a profile picture" tabIndex={-1} />
      <div className="actions">
        <button type="button" className="btn small-btn" disabled={Boolean(busy)} onClick={() => fileRef.current.click()}>{busy || (has ? 'Change picture' : 'Add a picture')}</button>
        {has ? <button type="button" className="btn small-btn" disabled={Boolean(busy)} onClick={remove}>Remove</button> : null}
      </div>
      <ErrorNote>{error}</ErrorNote>
    </div>
  );
}

function Profile({ state, email, onState }) {
  const [nickname, setNickname] = useState(state.me.nickname);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);

  async function save(e) {
    e.preventDefault();
    setError('');
    setSaved(false);
    try {
      onState(await rpc('update_my_profile', { p_nickname: nickname }));
      setSaved(true);
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <form className="card stack-lg" onSubmit={save}>
      <div className="name">You</div>
      <ProfilePicture state={state} onState={onState} />
      <div className="field">
        <label className="label" htmlFor="my-name">Name in the group</label>
        <input id="my-name" className="input" maxLength={20} required value={nickname} onChange={(e) => { setNickname(e.target.value); setSaved(false); }} />
      </div>
      <div className="small soft">{email}</div>
      <div className="small soft">Time zone: {state.me.timezone}. Your week and the Monday lock follow this. Ask an admin if it needs changing.</div>
      <ErrorNote>{error}</ErrorNote>
      {saved ? <div className="notice good" role="status">Saved.</div> : null}
      <button type="submit" className="btn" disabled={nickname.trim() === state.me.nickname}>Save name</button>
    </form>
  );
}

function MemberEditor({ m, meId, onSaved, onPicture }) {
  const [f, setF] = useState({
    nickname: m.nickname, title: m.title, sort_order: m.sort_order ?? '', timezone: m.timezone,
    eligible: m.eligible, can_manage_kitty: m.can_manage_kitty, is_admin: m.is_admin, active: m.active,
    is_ombudsman: Boolean(m.is_ombudsman), is_attorney: Boolean(m.is_attorney), is_treasurer: Boolean(m.is_treasurer),
  });
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const set = (k) => (e) => setF({ ...f, [k]: e.target.type === 'checkbox' ? e.target.checked : e.target.value });

  async function save(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      onSaved(await rpc('update_member', { p_user: m.id, p_patch: { ...f, sort_order: String(f.sort_order) } }));
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  const id = (k) => `${k}-${m.id}`;
  return (
    <form className="stack-lg" onSubmit={save} style={{ paddingTop: 12 }}>
      <MemberPicture m={m} meId={meId} onSaved={onPicture} />
      <div className="field"><label className="label" htmlFor={id('nick')}>Name</label><input id={id('nick')} className="input" maxLength={20} value={f.nickname} onChange={set('nickname')} /></div>
      <div className="field"><label className="label" htmlFor={id('title')}>Office (shown under the name)</label><input id={id('title')} className="input" maxLength={30} placeholder="e.g. Treasurer" value={f.title} onChange={set('title')} /></div>
      <div className="field"><label className="label" htmlFor={id('order')}>Position in the group list</label><input id={id('order')} className="input" inputMode="numeric" placeholder="1 is the top" value={f.sort_order} onChange={(e) => setF({ ...f, sort_order: e.target.value.replace(/[^0-9]/g, '') })} /></div>
      <div className="field"><label className="label" htmlFor={id('tz')}>Time zone</label><input id={id('tz')} className="input" value={f.timezone} onChange={set('timezone')} /><div className="tiny muted">For example Australia/Melbourne or Europe/London.</div></div>
      <label className="check"><input type="checkbox" checked={f.eligible} onChange={set('eligible')} />Eligible Member (can second disputes)</label>
      <label className="check"><input type="checkbox" checked={f.can_manage_kitty} onChange={set('can_manage_kitty')} />Kitty manager (can issue forfeits and mark paid)</label>
      <label className="check"><input type="checkbox" checked={f.is_admin} onChange={set('is_admin')} />Admin: President or VP (members, rules, approving swaps and leave, deciding disputes)</label>
      <label className="check"><input type="checkbox" checked={f.is_ombudsman} onChange={set('is_ombudsman')} />Ombudsman (reviews and mediates disputes, sends check-ins)</label>
      <label className="check"><input type="checkbox" checked={f.is_attorney} onChange={set('is_attorney')} />Attorney General (records agreements, runs votes, next in line after the Executive)</label>
      <label className="check"><input type="checkbox" checked={f.is_treasurer} onChange={set('is_treasurer')} />Treasurer (next in line after the Attorney General)</label>
      <label className="check"><input type="checkbox" checked={f.active} onChange={set('active')} />Active (untick to pause their membership)</label>
      <ErrorNote>{error}</ErrorNote>
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : `Save ${m.nickname}`}</button>
    </form>
  );
}

function Members({ refresh, meId }) {
  const load = useLoad(() => rpc('list_members'), []);
  const [openId, setOpenId] = useState(null);
  if (load.loading && !load.data) return <Loading />;
  return (
    <div className="stack">
      <div className="label">Members</div>
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>
      {(load.data || []).map((m) => (
        <div key={m.id} className="card">
          <button type="button" className="row between" style={{ width: '100%', border: 0, background: 'transparent', padding: 0, minHeight: 44, textAlign: 'left' }}
            aria-expanded={openId === m.id} onClick={() => setOpenId(openId === m.id ? null : m.id)}>
            <Avatar path={m.avatar_path} name={m.nickname} size={40} />
            <span className="stack grow" style={{ gap: 3, marginLeft: 12 }}>
              <span className="name" style={{ fontSize: 15 }}>{m.nickname}{m.active ? '' : ' (paused)'}</span>
              <span className="tiny muted">{[m.title, m.is_admin ? 'Admin' : '', m.can_manage_kitty ? 'Kitty' : '', m.is_ombudsman ? 'Ombudsman' : '', m.is_attorney ? 'Attorney General' : '', m.is_treasurer ? 'Treasurer' : '', m.eligible ? '' : 'Not eligible'].filter(Boolean).join(' · ') || 'Member'}</span>
              <span className="tiny muted">{m.email}</span>
            </span>
            <span className="small gold">{openId === m.id ? 'Close' : 'Edit'}</span>
          </button>
          {openId === m.id ? <MemberEditor m={m} meId={meId} onSaved={(list) => { load.setData(list); setOpenId(null); refresh(); }} onPicture={(list) => { load.setData(list); refresh(); }} /> : null}
        </div>
      ))}
    </div>
  );
}

function Rules({ refresh }) {
  const load = useLoad(() => rpc('get_admin_settings'), []);
  const [f, setF] = useState(null);
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const [busy, setBusy] = useState(false);
  useEffect(() => { if (load.data) setF(load.data); }, [load.data]);
  if (!f) return load.error ? <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote> : <Loading />;
  const set = (k) => (e) => { setF({ ...f, [k]: e.target.value }); setSaved(false); };

  async function save(e) {
    e.preventDefault();
    setError('');
    setBusy(true);
    try {
      const s = await rpc('update_settings', { p_patch: {
        group_name: f.group_name, min_goals: Number(f.min_goals), min_physical_minutes: Number(f.min_physical_minutes),
        forfeit_due_days: Number(f.forfeit_due_days), join_code: f.join_code,
        first_week_grace: Boolean(f.first_week_grace), dispute_fee: Number(f.dispute_fee),
        season_keep_pct: Number(f.season_keep_pct), season_keep_points: Number(f.season_keep_points),
        forfeit_amount: Number(f.forfeit_amount), weekly_cap: Number(f.weekly_cap), late_fee_24: Number(f.late_fee_24),
        late_fee_72: Number(f.late_fee_72), late_fee_after: Number(f.late_fee_after), late_proof_fee: Number(f.late_proof_fee),
        reused_proof_fee: Number(f.reused_proof_fee), activation_fee: Number(f.activation_fee), annual_leave_weeks: Number(f.annual_leave_weeks),
      } });
      load.setData(s);
      setSaved(true);
      refresh();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy(false);
    }
  }

  return (
    <form className="card stack-lg" onSubmit={save}>
      <div className="name">Rules</div>
      <div className="small soft">These follow the Terms of Reference. Change them here when the Terms change.</div>
      <div className="field"><label className="label" htmlFor="r-code">Join code (give this to new members)</label><input id="r-code" className="input" autoCapitalize="characters" value={f.join_code} onChange={set('join_code')} /></div>
      <div className="field"><label className="label" htmlFor="r-min">Minimum goals each week</label><input id="r-min" className="input" inputMode="numeric" value={f.min_goals} onChange={set('min_goals')} /></div>
      <div className="field"><label className="label" htmlFor="r-mins">Physical sessions must be over (minutes)</label><input id="r-mins" className="input" inputMode="numeric" value={f.min_physical_minutes} onChange={set('min_physical_minutes')} /></div>
      <div className="field"><label className="label" htmlFor="r-forfeit">Missed goals forfeit ($)</label><input id="r-forfeit" className="input" inputMode="decimal" value={f.forfeit_amount ?? ''} onChange={set('forfeit_amount')} /></div>
      <div className="field"><label className="label" htmlFor="r-cap">Most a member pays for one week: missed goals, late declaration and late proof ($)</label><input id="r-cap" className="input" inputMode="decimal" value={f.weekly_cap ?? ''} onChange={set('weekly_cap')} /></div>
      <div className="row" style={{ gap: 10 }}>
        <div className="field grow"><label className="label" htmlFor="r-l24">Late, within 24 h ($)</label><input id="r-l24" className="input" inputMode="decimal" value={f.late_fee_24 ?? ''} onChange={set('late_fee_24')} /></div>
        <div className="field grow"><label className="label" htmlFor="r-l72">Within 72 h ($)</label><input id="r-l72" className="input" inputMode="decimal" value={f.late_fee_72 ?? ''} onChange={set('late_fee_72')} /></div>
        <div className="field grow"><label className="label" htmlFor="r-lx">Later ($)</label><input id="r-lx" className="input" inputMode="decimal" value={f.late_fee_after ?? ''} onChange={set('late_fee_after')} /></div>
      </div>
      <div className="row" style={{ gap: 10 }}>
        <div className="field grow"><label className="label" htmlFor="r-lp">Late proof, each ($)</label><input id="r-lp" className="input" inputMode="decimal" value={f.late_proof_fee ?? ''} onChange={set('late_proof_fee')} /></div>
        <div className="field grow"><label className="label" htmlFor="r-rp">Reused proof ($)</label><input id="r-rp" className="input" inputMode="decimal" value={f.reused_proof_fee ?? ''} onChange={set('reused_proof_fee')} /></div>
      </div>
      <div className="field"><label className="label" htmlFor="r-act">Taking a missed week as Unpaid Leave: late fee plus ($)</label><input id="r-act" className="input" inputMode="decimal" value={f.activation_fee ?? ''} onChange={set('activation_fee')} /></div>
      <div className="field"><label className="label" htmlFor="r-days">Days to pay</label><input id="r-days" className="input" inputMode="numeric" value={f.forfeit_due_days} onChange={set('forfeit_due_days')} /></div>
      <div className="field"><label className="label" htmlFor="r-annual">Weeks of Annual Leave a year</label><input id="r-annual" className="input" inputMode="numeric" value={f.annual_leave_weeks ?? ''} onChange={set('annual_leave_weeks')} /></div>
      <div className="field"><label className="label" htmlFor="r-dfee">Dispute handling fee ($)</label><input id="r-dfee" className="input" inputMode="decimal" value={f.dispute_fee ?? ''} onChange={set('dispute_fee')} /></div>
      <div className="field"><label className="label" htmlFor="r-keep">Share of points kept into a new season (%)</label><input id="r-keep" className="input" inputMode="numeric" value={f.season_keep_pct ?? ''} onChange={set('season_keep_pct')} /></div>
      <div className="field"><label className="label" htmlFor="r-keepmax">Most points kept into a new season</label><input id="r-keepmax" className="input" inputMode="numeric" value={f.season_keep_points ?? ''} onChange={set('season_keep_points')} /></div>
      <label className="check">
        <input type="checkbox" checked={Boolean(f.first_week_grace)} onChange={(e) => { setF({ ...f, first_week_grace: e.target.checked }); setSaved(false); }} />
        New members can set goals for the week they join (for 24 hours after joining)
      </label>
      <div className="field"><label className="label" htmlFor="r-name">Group name (printed on the stamp)</label><input id="r-name" className="input" maxLength={40} value={f.group_name} onChange={set('group_name')} /></div>
      <ErrorNote>{error}</ErrorNote>
      {saved ? <div className="notice good" role="status">Rules saved.</div> : null}
      <button type="submit" className="btn primary" disabled={busy}>{busy ? 'Saving…' : 'Save rules'}</button>
    </form>
  );
}

// Sick Leave beyond a week without a certificate: the President or VP approves or declines the
// extra weeks (declined weeks become Unpaid Leave). Plus everyone's leave, for the Executive.
function LeaveApprovals() {
  const load = useLoad(() => rpc('get_leave'), []);
  const [error, setError] = useState('');
  const pending = (load.data && load.data.pending) || [];
  const all = (load.data && load.data.all) || [];
  if (!load.data) return null;

  async function decide(l, approve) {
    const text = approve
      ? `Approve the rest of ${l.nickname}'s Sick Leave?`
      : `Decline the rest of ${l.nickname}'s Sick Leave? Those weeks become Unpaid Leave.`;
    if (!window.confirm(text)) return;
    setError('');
    try {
      await rpc('decide_leave', { p_id: l.id, p_approve: approve });
      load.reload();
    } catch (err) {
      setError(err.message);
    }
  }

  return (
    <div className="stack">
      {pending.length ? <div className="label">Sick Leave waiting for you</div> : null}
      <ErrorNote>{error}</ErrorNote>
      {pending.map((l) => (
        <div key={l.id} className="card stack">
          <div className="name" style={{ fontSize: 15 }}>{l.nickname}: Sick Leave, {plural(l.weeks || 1, 'week')}</div>
          <div className="sub">{fmtDate(l.start_date)} to {fmtDate(l.end_date)}. {leaveStatus(l)}{l.note ? ` Note: ${l.note}` : ''}</div>
          <div className="tiny muted">No medical certificate. Approved weeks keep a full Kitty share only with one; declined weeks are Unpaid Leave (Clause 19(b)).</div>
          {l.is_mine ? <div className="tiny muted">The other member of the Executive has to decide your own leave.</div> : (
            <div className="actions">
              <button type="button" className="btn small-btn" onClick={() => decide(l, true)}>Approve the rest</button>
              <button type="button" className="btn small-btn danger" onClick={() => decide(l, false)}>Decline the rest</button>
            </div>
          )}
        </div>
      ))}
      <div className="label">Members' leave</div>
      {all.length === 0 ? <div className="card sub">No one has leave now, coming up, or in the last 4 weeks.</div> : null}
      {all.map((l) => (
        <div key={l.id} className="card stack">
          <div className="row between" style={{ alignItems: 'flex-start' }}>
            <div className="stack" style={{ gap: 3 }}>
              <span className="name" style={{ fontSize: 15 }}>{l.nickname} · {l.by_week ? LEAVE_NAME[l.kind] : l.kind === 'annual' ? 'Annual leave' : 'Sick or injury leave'}</span>
              <span className="sub">{l.start_date === l.end_date ? fmtDate(l.start_date) : `${fmtDate(l.start_date)} to ${fmtDate(l.end_date)}`}</span>
            </div>
            <span className="badge quiet">{l.state === 'past' ? 'Finished' : l.state === 'current' ? 'Now' : 'Upcoming'}</span>
          </div>
          <div className="small soft">{leaveStatus(l)}{l.note ? ` · ${l.note}` : ''}</div>
          {l.certificate_path ? <div className="row" style={{ gap: 8 }}><ProofThumb path={l.certificate_path} label={`${l.nickname}'s medical certificate`} /><span className="tiny muted">Medical certificate (only the Executive sees it)</span></div> : null}
        </div>
      ))}
    </div>
  );
}

// Swaps and double sessions waiting for an answer (Clauses 12 and 15(a)). The President or VP
// first; after 24 hours the Attorney General; after 48 hours the Treasurer.
function RequestApprovals({ state }) {
  const load = useLoad(() => rpc('get_requests'), []);
  const [error, setError] = useState('');
  const waiting = (load.data && load.data.waiting) || [];
  if (!load.data || waiting.length === 0) return null;
  async function decide(r, approve) {
    const what = r.kind === 'swap' ? `swap of 1 ${r.from_activity} for ${r.to_activity}` : `second ${r.from_activity} today`;
    const note = window.prompt(`${approve ? 'Approve' : 'Decline'} ${r.nickname}'s ${what}? Add a note if you like:`, '');
    if (note === null) return;
    setError('');
    try { load.setData(await rpc('decide_request', { p_id: r.id, p_approve: approve, p_note: note })); } catch (err) { setError(err.message); }
  }
  return (
    <div className="stack">
      <div className="label">Swaps and double sessions to approve</div>
      <ErrorNote>{error}</ErrorNote>
      {waiting.map((r) => (
        <div key={r.id} className="card stack">
          <div className="name" style={{ fontSize: 15 }}>
            {r.nickname}: {r.kind === 'swap' ? `1 ${r.from_activity} → ${r.to_activity}` : `a second ${r.from_activity} today`}
          </div>
          {r.reason ? <div className="small soft">{r.kind === 'swap' ? `Injury: ${r.reason}` : r.reason}</div> : null}
          <div className="tiny muted">Asked {fmtDayTime(r.created_at, state.me.timezone)}{r.kind === 'swap' ? '. It has to suit the injury and take similar effort.' : ''}</div>
          {r.can_decide ? (
            <div className="actions">
              <button type="button" className="btn small-btn" onClick={() => decide(r, true)}>Approve</button>
              <button type="button" className="btn small-btn danger" onClick={() => decide(r, false)}>Decline</button>
            </div>
          ) : <div className="tiny muted">The President or VP answers first. The Attorney General can after 24 hours, then the Treasurer after 48.</div>}
        </div>
      ))}
    </div>
  );
}

// The Ombudsman's check-ins (Clause 20(a)): who has not declared, and the fee if they do now.
function CheckIns({ state }) {
  const load = useLoad(() => rpc('get_checkins'), []);
  if (!load.data) return null;
  const { late, auto_unpaid: auto } = load.data;
  if (late.length === 0 && auto.length === 0) return null;
  const tz = state.me.timezone;
  return (
    <div className="stack">
      <div className="label">Check-ins to send (Clause 20)</div>
      {late.map((x) => (
        <div key={x.id} className="card stack" style={{ gap: 4 }}>
          <div className="name" style={{ fontSize: 15 }}>{x.nickname} hasn't declared this week</div>
          <div className="small soft">Late fee now: {money(x.fee)}{x.next_at ? `, until ${fmtDayTime(new Date(new Date(x.next_at).getTime() - 60000).toISOString(), tz)}` : ''}. {x.fee < 50 ? 'They can still take the week as Unpaid Leave for the late fee + $20.' : 'Still nothing by next Monday night means automatic Unpaid Leave.'}</div>
        </div>
      ))}
      {auto.map((x) => (
        <div key={x.id} className="card stack" style={{ gap: 4 }}>
          <div className="name" style={{ fontSize: 15 }}>{x.nickname} is on automatic Unpaid Leave</div>
          <div className="small soft">Since the week of {fmtDate(x.since, false)}. Send the final check-in. It ends when they set goals again.</div>
        </div>
      ))}
    </div>
  );
}

export default function More({ state, email, onState, refresh }) {
  return (
    <main className="screen">
      <Head eyebrow={state.settings.group_name} title="More" />
      <a className="btn primary" href="#/rewards">Rank, badges and stamp style</a>
      <Profile state={state} email={email} onState={onState} />
      <a className="btn" href="#/leave">Sick, injured or away? Take leave</a>
      <a className="btn" href="#/disputes">Disputes</a>
      {state.me.is_admin || state.me.is_attorney || state.me.is_treasurer ? <RequestApprovals state={state} /> : null}
      {state.me.is_ombudsman || state.me.is_attorney || state.me.is_admin ? <CheckIns state={state} /> : null}
      {state.me.is_admin ? (
        <>
          <LeaveApprovals />
          <Members refresh={refresh} meId={state.me.id} />
          <Rules refresh={refresh} />
        </>
      ) : null}
      <button type="button" className="btn" onClick={() => supabase.auth.signOut()}>Sign out</button>
    </main>
  );
}
