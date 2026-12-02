import React, { useState } from 'react';
import { rpc } from '../api.js';
import { addDays, fmtDate, money } from '../format.js';
import { ErrorNote, Head, Icon, Loading, useLoad } from '../ui.jsx';

const KIND = {
  forfeit: 'Forfeit', fee: 'Fee', other: 'Other', late_declaration: 'Late declaration', late_proof: 'Late proof',
  reused_proof: 'Reused proof', activation: 'Unpaid Leave activated',
};

function describe(e) {
  if (e.kind === 'fee' || e.kind === 'other') return e.note || KIND[e.kind];
  const base = `${KIND[e.kind]}, week of ${fmtDate(e.week_start, false)}`;
  return e.note && e.kind !== 'activation' ? `${base} · ${e.note}` : base;
}

export default function Kitty({ state }) {
  const load = useLoad(() => rpc('get_kitty'), []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [adding, setAdding] = useState(false);
  const blank = { user: '', kind: 'fee', amount: '', note: '', week: addDays(state.week_start, -7) };
  const [form, setForm] = useState(blank);
  const k = load.data;
  const weeks = [0, 1, 2, 3, 4].map((i) => addDays(state.week_start, -7 * i));
  const needsWeek = form.kind === 'late_proof' || form.kind === 'reused_proof';

  async function act(fn, args, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return false;
    setError('');
    setBusy(true);
    try {
      load.setData(await rpc(fn, args));
      return true;
    } catch (e) {
      setError(e.message);
      return false;
    } finally {
      setBusy(false);
    }
  }

  async function addEntry(e) {
    e.preventDefault();
    const ok = await act('add_entry', { p_user: form.user, p_kind: form.kind, p_amount: Number(form.amount), p_note: form.note, p_week: needsWeek ? form.week : null });
    if (ok) { setAdding(false); setForm(blank); }
  }

  return (
    <main className="screen">
      <Head eyebrow="Held by the Treasurer" title="The Kitty" side={<a className="small" href="#/disputes">Disputes</a>} />
      {load.loading && !k ? <Loading /> : null}
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>

      {k ? (
        <>
          <div className="card stack-lg">
            <div className="kitty-totals">
              <div className="stack" style={{ gap: 6 }}>
                <div className="small soft">In the Kitty</div>
                <div className="kitty-num gold">{money(k.in_kitty)}</div>
              </div>
              <div className="stack" style={{ gap: 6 }}>
                <div className="small soft">Still owed</div>
                <div className={`kitty-num${k.owed > 0 ? ' warn' : ''}`}>{money(k.owed)}</div>
              </div>
            </div>
            <div className="rule-line">
              Missed goals: {money(k.forfeit_amount)}, however many were missed. Late declaration ({money(k.late_fee_24)}, {money(k.late_fee_72)} or {money(k.late_fee_after)}) and late proof ({money(k.late_proof_fee)} each) count toward a {money(k.weekly_cap)} cap a week. Reused proof is {money(k.reused_proof_fee)} on top. Pay the Treasurer within {k.forfeit_due_days} days.
            </div>
          </div>

          <ErrorNote>{error}</ErrorNote>

          {k.can_manage && k.misses.length > 0 ? (
            <div className="stack">
              <div className="label">Finished weeks to decide</div>
              {k.misses.map((m) => (
                <div key={`${m.user_id}-${m.week_start}`} className="card stack">
                  <div className="row between">
                    <div className="stack" style={{ gap: 3 }}>
                      <span className="name" style={{ fontSize: 15 }}>{m.nickname}</span>
                      <span className="sub">Week of {fmtDate(m.week_start, false)} · {m.total === 0 ? 'nothing declared' : `${m.done} of ${m.total} done`}</span>
                      <span className="tiny muted">{m.why}</span>
                    </div>
                    <a className="small" href={`#/member/${m.user_id}`}>View</a>
                  </div>
                  <div className="actions">
                    <button type="button" className="btn small-btn" disabled={busy}
                      onClick={() => act('issue_forfeit', { p_user: m.user_id, p_week: m.week_start }, `Issue a ${money(m.amount)} forfeit to ${m.nickname}?`)}>
                      Issue {money(m.amount)} forfeit
                    </button>
                    <button type="button" className="btn small-btn" disabled={busy || m.is_mine}
                      onClick={() => act('excuse_week', { p_user: m.user_id, p_week: m.week_start, p_note: '' }, `Excuse ${m.nickname} for that week? No forfeit, and their streak is not broken.`)}>
                      Excuse
                    </button>
                  </div>
                  {m.is_mine ? <div className="tiny muted">Another Kitty manager has to excuse your own week.</div> : null}
                </div>
              ))}
            </div>
          ) : null}

          <div className="stack">
            <div className="label">Forfeits and fees</div>
            {k.entries.length === 0 ? <div className="card sub">Nothing in the ledger yet.</div> : null}
            {k.entries.map((e) => (
              <div key={e.id} className={`card stack${e.status === 'owed' ? ' owed' : ''}${e.status === 'waived' ? ' waived' : ''}`}>
                <div className="row between" style={{ alignItems: 'flex-start' }}>
                  <div className="stack" style={{ gap: 3 }}>
                    <span className="name" style={{ fontSize: 15 }}>{e.nickname}</span>
                    <span className="sub">{describe(e)}</span>
                  </div>
                  <span className="amount">{money(e.amount)}</span>
                </div>
                {e.status === 'waived' ? (
                  <div className="row small soft" style={{ gap: 6 }}>
                    <Icon name="check" size={14} color="var(--accent)" width={2.8} />Waived{e.paid_at ? '. It was already paid, so refund it.' : ''}
                  </div>
                ) : e.status === 'refunded' ? (
                  <div className="row small soft" style={{ gap: 6 }}>
                    <Icon name="check" size={14} color="var(--accent)" width={2.8} />The dispute succeeded: the Treasurer refunds this fee
                  </div>
                ) : e.status === 'owed' && e.on_hold ? (
                  <div className="row small soft" style={{ gap: 6 }}>
                    <Icon name="clock" size={16} />On hold while it is disputed. Due 10 days after the decision.
                  </div>
                ) : e.status === 'owed' ? (
                  <div className="row small warn" style={{ gap: 6, fontWeight: 600 }}>
                    <Icon name="clock" size={16} color="var(--warn)" />Owed{e.due_date ? `, due ${fmtDate(e.due_date, false)}` : ''}
                  </div>
                ) : (
                  <div className="row small soft" style={{ gap: 6 }}>
                    <Icon name="check" size={14} color="var(--accent)" width={2.800} />Paid {e.paid_at ? fmtDate(e.paid_at.slice(0, 10), false) : ''}
                  </div>
                )}
                {e.dispute_id
                  ? <a className="link-btn" style={{ alignSelf: 'flex-start' }} href={`#/dispute/${e.dispute_id}`}>See the dispute</a>
                  : !['waived', 'refunded'].includes(e.status) && !e.is_dispute_fee && new Date(state.now) < new Date(e.dispute_until) ? <a className="link-btn" style={{ alignSelf: 'flex-start' }} href={`#/dispute/new/forfeit/${e.id}`}>Dispute</a> : null}
                {k.can_manage && !['waived', 'refunded'].includes(e.status) ? (
                  e.is_mine ? <div className="tiny muted">Another Kitty manager has to mark your own entry.</div> : (
                    <div className="actions">
                      {e.status === 'owed'
                        ? <button type="button" className="btn small-btn" disabled={busy} onClick={() => act('set_paid', { p_id: e.id, p_paid: true })}>Mark paid</button>
                        : <button type="button" className="btn small-btn" disabled={busy} onClick={() => act('set_paid', { p_id: e.id, p_paid: false })}>Mark unpaid</button>}
                      <button type="button" className="btn small-btn danger" disabled={busy} onClick={() => act('delete_entry', { p_id: e.id }, `Delete this ${money(e.amount)} entry for ${e.nickname}?`)}>Delete</button>
                    </div>
                  )
                ) : null}
              </div>
            ))}
          </div>

          {k.can_manage ? (
            adding ? (
              <form className="card stack-lg" onSubmit={addEntry}>
                <div className="name">Add an entry</div>
                <div className="field">
                  <label className="label" htmlFor="entry-user">Member</label>
                  <select id="entry-user" className="select" required value={form.user} onChange={(e) => setForm({ ...form, user: e.target.value })}>
                    <option value="">Choose a member</option>
                    {k.members.map((m) => <option key={m.id} value={m.id}>{m.nickname}</option>)}
                  </select>
                </div>
                <div className="field">
                  <label className="label" htmlFor="entry-kind">Type</label>
                  <select id="entry-kind" className="select" value={form.kind}
                    onChange={(e) => {
                      const kind = e.target.value;
                      const amount = kind === 'late_proof' ? String(k.late_proof_fee) : kind === 'reused_proof' ? String(k.reused_proof_fee) : form.amount;
                      setForm({ ...form, kind, amount });
                    }}>
                    <option value="fee">Fee</option>
                    <option value="late_proof">Late proof ({money(k.late_proof_fee)}, counts toward the weekly cap)</option>
                    <option value="reused_proof">Reused proof ({money(k.reused_proof_fee)}, on top of the cap)</option>
                    <option value="other">Other</option>
                  </select>
                </div>
                {needsWeek ? (
                  <div className="field">
                    <label className="label" htmlFor="entry-week">Week</label>
                    <select id="entry-week" className="select" value={form.week} onChange={(e) => setForm({ ...form, week: e.target.value })}>
                      {weeks.map((w) => <option key={w} value={w}>Week of {fmtDate(w)}</option>)}
                    </select>
                  </div>
                ) : null}
                <div className="field">
                  <label className="label" htmlFor="entry-amount">Amount ($)</label>
                  <input id="entry-amount" className="input" inputMode="decimal" required value={form.amount} onChange={(e) => setForm({ ...form, amount: e.target.value.replace(/[^0-9.]/g, '') })} />
                </div>
                <div className="field">
                  <label className="label" htmlFor="entry-note">What it is for</label>
                  <input id="entry-note" className="input" maxLength={140} required value={form.note} onChange={(e) => setForm({ ...form, note: e.target.value })} />
                </div>
                <button type="submit" className="btn primary" disabled={busy}>Add entry</button>
                <button type="button" className="btn" onClick={() => setAdding(false)}>Cancel</button>
              </form>
            ) : (
              <button type="button" className="btn dashed" onClick={() => setAdding(true)}><Icon name="plus" size={16} width={2.6} />Add a fee, late proof or reused proof</button>
            )
          ) : null}

          <div className="small muted center">Payments go through Beem. The Kitty managers mark them paid here.</div>
        </>
      ) : null}
    </main>
  );
}
