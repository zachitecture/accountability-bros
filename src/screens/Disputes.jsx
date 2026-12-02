import React, { useEffect, useRef, useState } from 'react';
import { rpc, uploadProof } from '../api.js';
import { compressPhoto } from '../image.js';
import { fmtDayTime, money } from '../format.js';
import { ErrorNote, Head, Icon, Loading, ProofThumb, go, useLoad } from '../ui.jsx';

const STATUS = {
  draft: 'Draft',
  advice: 'Draft, with the Ombudsman for advice',
  seconding: 'Waiting for a seconder',
  fee: 'Waiting for the fee',
  open: 'With the Ombudsman',
  mediation: 'With the Ombudsman',
  agreed: 'Agreed, being recorded',
  decision: 'Waiting for a verdict',
  upheld: 'Upheld',
  dismissed: 'Dismissed',
  resolved: 'Resolved by agreement',
  withdrawn: 'Withdrawn',
};
const CLOSED = ['upheld', 'dismissed', 'resolved', 'withdrawn'];
const LIVE = ['seconding', 'fee', 'open', 'mediation', 'agreed', 'decision'];

const KIND = { forfeit: 'A forfeit or fee', log: 'A session', goals: 'Goals', other: 'Something else' };

// The deadline is midnight at the start of Monday; say it as "Sun 20 Dec, 11:59 pm".
const lodgeBy = (iso, tz) => fmtDayTime(new Date(new Date(iso).getTime() - 60000).toISOString(), tz);

function StatusBadge({ status }) {
  return <span className={`status ${status}`}>{STATUS[status]}</span>;
}

function Row({ d, tz }) {
  const who = d.is_mine ? 'You' : d.lodger_name;
  const when = d.lodged_at ? `lodged ${fmtDayTime(d.lodged_at, tz)}` : 'not lodged yet';
  return (
    <a href={`#/dispute/${d.id}`} className="card stack" style={{ textDecoration: 'none', color: 'var(--text)' }}>
      <div className="row between" style={{ alignItems: 'flex-start' }}>
        <span className="name" style={{ fontSize: 15 }}>{d.subject_label || d.grounds || KIND[d.kind]}</span>
        <StatusBadge status={d.status} />
      </div>
      <span className="sub">{who}, {when}</span>
      {d.needs_me ? <span className="small gold" style={{ fontWeight: 700 }}>{d.needs_me}</span> : null}
    </a>
  );
}

// ---- #/disputes: everything lodged (public), plus your own drafts
export function Disputes({ state }) {
  const load = useLoad(() => rpc('list_disputes'), []);
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const list = load.data?.disputes || [];
  const tz = state.me.timezone;
  const needs = list.filter((d) => d.needs_me);
  const drafts = list.filter((d) => !d.needs_me && d.is_mine && (d.status === 'draft' || d.status === 'advice'));
  const open = list.filter((d) => !d.needs_me && LIVE.includes(d.status));
  const closed = list.filter((d) => !d.needs_me && CLOSED.includes(d.status));

  async function startOther() {
    setError('');
    setBusy(true);
    try {
      const d = await rpc('save_dispute', { p_id: null, p_kind: 'other', p_ref: null, p_standing: 'affected', p_seconder: null, p_grounds: '', p_evidence: '', p_evidence_paths: [] });
      go(`dispute/${d.id}`);
    } catch (e) {
      setError(e.message);
      setBusy(false);
    }
  }

  const section = (label, rows) => (rows.length ? (
    <div className="stack">
      <div className="label">{label}</div>
      {rows.map((d) => <Row key={d.id} d={d} tz={tz} />)}
    </div>
  ) : null);

  return (
    <main className="screen">
      <a className="back" href="#/kitty"><Icon name="back" size={18} width={2.4} />The Kitty</a>
      <Head eyebrow="Clause 23" title="Disputes" />
      {load.loading && !load.data ? <Loading /> : null}
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>
      {load.data ? (
        <>
          <div className="card stack small soft">
            <div>Lodge by the end of the Sunday of the week after what you're disputing.</div>
            <div>A dispute about your own forfeit, goals, proof, leave or conduct, or one asking to cancel or reduce a forfeit, costs {money(load.data.fee)}. It goes ahead once the fee is paid, and the fee is refunded if it succeeds. Saying someone else didn't follow the rules is free.</div>
            <div>The Ombudsman reviews it and tries to get everyone to agree. If that fails, the President or VP decides. With no verdict in 24 hours it passes to the Attorney General, then the Treasurer, then a weighted vote.</div>
            <div>To dispute a forfeit, a session or someone's goals, tap Dispute next to it in the Kitty or on that member's record.</div>
          </div>
          {section('Needs you', needs)}
          {section('Your drafts', drafts)}
          {section('Open', open)}
          {section('Closed', closed)}
          {list.length === 0 ? <div className="card sub">No disputes yet.</div> : null}
          <ErrorNote>{error}</ErrorNote>
          <button type="button" className="btn dashed" disabled={busy} onClick={startOther}><Icon name="plus" size={16} width={2.6} />Dispute something else</button>
        </>
      ) : null}
    </main>
  );
}

// ---- #/dispute/new/<kind>/<ref>: open (or pick up) a draft, then show it
export function DisputeNew({ kind, target }) {
  const [error, setError] = useState('');
  useEffect(() => {
    let live = true;
    rpc('save_dispute', { p_id: null, p_kind: kind, p_ref: target, p_standing: 'affected', p_seconder: null, p_grounds: '', p_evidence: '', p_evidence_paths: [] })
      .then((d) => { if (live) window.location.replace(`#/dispute/${d.id}`); })
      .catch((e) => { if (live) setError(e.message); });
    return () => { live = false; };
  }, [kind, target]);
  return (
    <main className="screen">
      <a className="back" href="#/disputes"><Icon name="back" size={18} width={2.4} />Disputes</a>
      <Head eyebrow="Notice of Dispute" title="Starting a dispute" />
      {error ? <ErrorNote>{error}</ErrorNote> : <Loading />}
    </main>
  );
}

function Draft({ d, state, onSaved }) {
  const canAffected = d.kind === 'other' || d.subject_user === state.me.id;
  const [standing, setStanding] = useState(d.standing === 'affected' && !canAffected ? 'seconded' : d.standing);
  const [seconder, setSeconder] = useState(d.seconder || '');
  const [grounds, setGrounds] = useState(d.grounds);
  const [evidence, setEvidence] = useState(d.evidence);
  const [paths, setPaths] = useState(d.evidence_paths || []);
  const [feeType, setFeeType] = useState(d.fee_type);
  const [refDate, setRefDate] = useState(d.ref_date || '');
  const [aboutOmb, setAboutOmb] = useState(Boolean(d.about_ombudsman));
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [saved, setSaved] = useState(false);
  const fileRef = useRef(null);
  const fee = money(d.fee);
  const needsFee = d.kind === 'forfeit' || (d.kind === 'other' && feeType === 'own');
  const today = new Intl.DateTimeFormat('en-CA', { timeZone: state.me.timezone }).format(new Date(state.now));

  const payload = () => ({
    p_id: d.id, p_kind: d.kind, p_ref: null, p_standing: standing,
    p_seconder: standing === 'seconded' && seconder ? seconder : null,
    p_grounds: grounds, p_evidence: evidence, p_evidence_paths: paths,
    p_fee_type: d.kind === 'other' ? feeType : null, p_ref_date: d.kind === 'other' && refDate ? refDate : null,
    p_about_ombudsman: d.kind === 'other' ? aboutOmb : null,
  });

  async function run(label, fn) {
    setError('');
    setSaved(false);
    setBusy(label);
    try {
      await fn();
    } catch (e) {
      setError(e.message);
    } finally {
      setBusy('');
    }
  }

  const save = () => run('Saving…', async () => { onSaved(await rpc('save_dispute', payload())); setSaved(true); });
  const ask = () => run('Sending…', async () => {
    await rpc('save_dispute', payload());
    onSaved(await rpc('ask_ombudsman', { p_id: d.id }));
  });
  const lodge = () => {
    const feeText = needsFee
      ? `A ${fee} fee goes in the Kitty. The dispute goes ahead once it is paid, and it is refunded if the dispute succeeds.`
      : 'There is no fee.';
    const text = standing === 'seconded'
      ? `Lodge this dispute? It goes to ${d.seconders.find((s) => s.id === seconder)?.nickname || 'your seconder'} to second first. ${feeText}`
      : `Lodge this dispute? ${feeText}`;
    if (!window.confirm(text)) return;
    run('Lodging…', async () => {
      await rpc('save_dispute', payload());
      onSaved(await rpc('lodge_dispute', { p_id: d.id }));
    });
  };
  const remove = () => {
    if (!window.confirm('Delete this draft?')) return;
    run('Deleting…', async () => { await rpc('delete_dispute', { p_id: d.id }); go('disputes'); });
  };

  async function addPhoto(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    run('Uploading…', async () => {
      const blob = await compressPhoto(file);
      const path = await uploadProof(state.me.id, blob);
      setPaths((p) => [...p, path]);
    });
  }

  return (
    <div className="stack-lg">
      {d.seconder_declined ? <div className="notice error" role="status">{d.seconder_declined} declined to second this. Choose someone else, or change your standing.</div> : null}
      {d.advice ? (
        <div className="card stack">
          <div className="label">Advice from {d.advice_name || 'the Ombudsman'} (only you see this)</div>
          <div className="small note-text">{d.advice}</div>
        </div>
      ) : null}

      {d.kind === 'other' ? (
        <>
          <div className="field">
            <label className="label" htmlFor="ref-date">When did the decision or event happen?</label>
            <input id="ref-date" className="input" type="date" max={today} value={refDate} onChange={(e) => setRefDate(e.target.value)} />
          </div>
          <fieldset className="stack plain">
            <legend className="label">What kind of dispute is it?</legend>
            <label className="check"><input type="radio" name="feetype" checked={feeType === 'own'} onChange={() => setFeeType('own')} />About my own forfeit, goals, proof, leave or conduct, or asking to cancel or reduce a forfeit ({fee})</label>
            <label className="check"><input type="radio" name="feetype" checked={feeType === 'other'} onChange={() => setFeeType('other')} />Someone else didn't follow the rules (free)</label>
            <label className="check"><input type="checkbox" checked={aboutOmb} onChange={(e) => setAboutOmb(e.target.checked)} />It's about an Ombudsman check-in, notice or strike (the Attorney General reviews it)</label>
          </fieldset>
        </>
      ) : null}

      <fieldset className="stack plain">
        <legend className="label">1. Your standing</legend>
        {canAffected ? (
          <label className="check"><input type="radio" name="standing" checked={standing === 'affected'} onChange={() => setStanding('affected')} />I'm directly affected</label>
        ) : null}
        <label className="check"><input type="radio" name="standing" checked={standing === 'seconded'} onChange={() => setStanding('seconded')} />Another member seconds me</label>
        {standing === 'seconded' ? (
          <div className="field">
            <label className="label" htmlFor="seconder">Seconded by</label>
            <select id="seconder" className="select" value={seconder} onChange={(e) => setSeconder(e.target.value)}>
              <option value="">Choose an Eligible Member</option>
              {d.seconders.map((s) => <option key={s.id} value={s.id}>{s.nickname}</option>)}
            </select>
            <div className="tiny muted">They get asked in the app to second it before it is lodged.</div>
          </div>
        ) : null}
        {state.me.is_attorney ? (
          <label className="check"><input type="radio" name="standing" checked={standing === 'attorney'} onChange={() => setStanding('attorney')} />Attorney General: no seconder needed</label>
        ) : null}
      </fieldset>

      <div className="field">
        <label className="label" htmlFor="grounds">2. Grounds of dispute</label>
        <textarea id="grounds" className="textarea" maxLength={2000} placeholder="What is wrong, and what should happen instead" value={grounds} onChange={(e) => setGrounds(e.target.value)} />
        <div className="tiny muted">Unseconded grumbling does not constitute a dispute.</div>
      </div>

      <div className="field">
        <label className="label" htmlFor="evidence">3. Evidence</label>
        <textarea id="evidence" className="textarea" style={{ minHeight: 64 }} maxLength={2000} placeholder="Watch data, timestamps, witnesses" value={evidence} onChange={(e) => setEvidence(e.target.value)} />
        <input ref={fileRef} className="sr" type="file" accept="image/*" onChange={addPhoto} aria-label="Add an evidence photo" tabIndex={-1} />
        {paths.length ? (
          <div className="row wrap" style={{ gap: 8 }}>
            {paths.map((p) => (
              <span key={p} className="stack center" style={{ gap: 2 }}>
                <ProofThumb path={p} label="Evidence photo" />
                <button type="button" className="link-btn tiny" onClick={() => setPaths((x) => x.filter((y) => y !== p))}>Remove</button>
              </span>
            ))}
          </div>
        ) : null}
        {paths.length < 3 ? (
          <button type="button" className="btn dashed" onClick={() => fileRef.current.click()}><Icon name="camera" size={18} width={2} />Add a screenshot or photo</button>
        ) : null}
      </div>

      <div className={`small ${d.past_deadline ? 'warn' : 'soft'}`}>
        {d.deadline
          ? (d.past_deadline ? `The time to lodge this closed ${lodgeBy(d.deadline, state.me.timezone)}.` : `Lodge by ${lodgeBy(d.deadline, state.me.timezone)}.`)
          : 'Lodge by the end of the Sunday of the week after it happened.'}
        {needsFee ? ` Costs ${fee}, refunded if it succeeds.` : ' No fee.'}
      </div>

      <ErrorNote>{error}</ErrorNote>
      {saved ? <div className="notice good" role="status">Draft saved. Only you can see it.</div> : null}
      <div className="stack">
        {d.can_ask ? <button type="button" className="btn" disabled={Boolean(busy)} onClick={ask}>Ask the Ombudsman first (no fee)</button> : null}
        <button type="button" className="btn primary" disabled={Boolean(busy) || d.past_deadline} onClick={lodge}>{busy || (needsFee ? `Lodge dispute · ${fee}` : 'Lodge dispute (no fee)')}</button>
        <button type="button" className="btn" disabled={Boolean(busy)} onClick={save}>Save draft</button>
        <button type="button" className="link-btn center" disabled={Boolean(busy)} onClick={remove}>Delete draft</button>
      </div>
    </div>
  );
}

function NoteAction({ label, initial = '', placeholder, buttons, children }) {
  const [text, setText] = useState(initial);
  const [busy, setBusy] = useState(false);
  const [error, setError] = useState('');
  const id = `note-${label.replace(/\W+/g, '-')}`;
  return (
    <div className="card stack">
      <label className="label" htmlFor={id}>{label}</label>
      <textarea id={id} className="textarea" maxLength={2000} placeholder={placeholder} value={text} onChange={(e) => setText(e.target.value)} />
      {children}
      <ErrorNote>{error}</ErrorNote>
      <div className="actions">
        {buttons.map(([name, fn, confirmText, cls]) => (
          <button key={name} type="button" className={`btn small-btn ${cls || ''}`} disabled={busy} onClick={async () => {
            if (confirmText && !window.confirm(confirmText)) return;
            setError('');
            setBusy(true);
            try { await fn(text); } catch (e) { setError(e.message); } finally { setBusy(false); }
          }}>{name}</button>
        ))}
      </div>
    </div>
  );
}

function stageText(d, tz) {
  const until = d.stage_until ? fmtDayTime(d.stage_until, tz) : '';
  if (d.stage === 'exec') return `Waiting for the President or VP's verdict, until ${until}.`;
  if (d.stage === 'ag') return `No verdict from the President or VP in 24 hours, so it is the Attorney General's turn, until ${until}.`;
  if (d.stage === 'treasurer') return `It is now the Treasurer's turn to give the verdict, until ${until}.`;
  return 'No officer gave a verdict in time, so it goes to a weighted vote (Clause 6). The Attorney General runs it and records the result here.';
}

// ---- #/dispute/<id>
export function Dispute({ state, id }) {
  const load = useLoad(() => rpc('get_dispute', { p_id: id }), [id]);
  const [error, setError] = useState('');
  const [amount, setAmount] = useState('');
  const [refund, setRefund] = useState(false);
  const d = load.data;
  const tz = state.me.timezone;

  async function act(fn, args, confirmText) {
    if (confirmText && !window.confirm(confirmText)) return;
    setError('');
    try {
      load.setData(await rpc(fn, args));
    } catch (e) {
      setError(e.message);
    }
  }
  async function dismiss() {
    const reason = window.prompt('Dismiss this dispute as frivolous or vexatious? The fee is kept. Give a short reason:');
    if (reason === null) return;
    act('dismiss_dispute', { p_id: d.id, p_note: reason });
  }

  let upholdText = 'Uphold this dispute? The handling fee is refunded.';
  if (d && d.kind === 'forfeit') upholdText += ' The disputed Kitty entry is waived.';
  if (d && d.kind === 'log') upholdText += ` ${d.subject_name}'s session is removed from the record.`;
  if (d && d.kind === 'goals') upholdText += ` Then fix ${d.subject_name}'s goals from their record.`;
  const dismissText = d && d.kind === 'forfeit' ? 'Dismiss this dispute? The forfeit stands and is due 10 days from now, and the fee is kept.' : 'Dismiss this dispute? The fee is kept.';
  const howDecided = d ? (d.decided_how === 'frivolous' ? 'Dismissed as frivolous' : d.decided_how === 'vote' ? `Weighted vote: ${d.status}, recorded` : d.status === 'upheld' ? 'Upheld' : 'Dismissed') : '';

  return (
    <main className="screen">
      <a className="back" href="#/disputes"><Icon name="back" size={18} width={2.4} />Disputes</a>
      {load.loading && !d ? <Loading /> : null}
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>
      {d ? (
        <>
          <Head eyebrow="Notice of Dispute · Clause 23" title={STATUS[d.status]} />

          <div className="card row" style={{ alignItems: 'flex-start' }}>
            {d.log_photo ? <ProofThumb path={d.log_photo} label={d.subject_label} /> : null}
            <div className="stack grow" style={{ gap: 4 }}>
              <span className="label">Disputing</span>
              <span className="name" style={{ fontSize: 15 }}>{d.subject_label || KIND[d.kind]}</span>
              <span className="sub">By {d.is_mine ? 'you' : d.lodger_name}{d.lodged_at ? `, lodged ${fmtDayTime(d.lodged_at, tz)}` : ''}</span>
              {d.subject_user && d.subject_user !== state.me.id ? <a className="small" href={`#/member/${d.subject_user}`}>{d.subject_name}'s record</a> : null}
            </div>
          </div>

          {d.can_edit ? <Draft key={`${d.id}-${d.status}-${d.advice_at || ''}-${d.seconder_declined}`} d={d} state={state} onSaved={load.setData} /> : (
            <>
              {d.status === 'advice' && d.is_mine ? <div className="notice" role="status">With the Ombudsman for advice. Their advice will show here, then you can lodge it or drop it.</div> : null}
              {d.status === 'seconding' ? <div className="notice" role="status">Waiting for {d.seconder_name} to second it.</div> : null}
              {d.status === 'fee' ? (
                <div className="notice error" role="status">
                  Waiting for the {money(d.fee)} handling fee. The dispute has no effect until the Treasurer marks it paid{d.is_mine ? '. Pay through Beem as usual.' : '.'}
                </div>
              ) : null}
              {d.status === 'open' || d.status === 'mediation' ? (
                <div className="notice" role="status">
                  {d.reviewer_name || 'The Ombudsman'} is reviewing this and will try to get everyone to agree{d.mediation_until ? `, for up to 7 days (until ${fmtDayTime(d.mediation_until, tz)})` : ''}. If that fails, it goes to the Executive.
                </div>
              ) : null}
              {d.status === 'agreed' ? (
                <div className="notice" role="status">
                  Agreed. Waiting for the Attorney General to record it{d.needs_confirm && !d.confirmed_at ? ', and for the President or VP to confirm it, since it reduces a forfeit' : ''}.
                </div>
              ) : null}
              {d.status === 'decision' ? <div className="notice" role="status">{stageText(d, tz)}</div> : null}

              <div className="card stack">
                <div className="label">Standing</div>
                <div className="small">{d.standing === 'affected' ? 'Directly affected' : d.standing === 'attorney' ? 'Lodged by the Attorney General, no seconder needed' : `Seconded by ${d.seconder_name || 'a member'}${d.seconded_at ? `, ${fmtDayTime(d.seconded_at, tz)}` : ''}`}</div>
                <div className="label">Grounds</div>
                <div className="small note-text">{d.grounds}</div>
                {d.evidence || d.evidence_paths.length ? <div className="label">Evidence</div> : null}
                {d.evidence ? <div className="small note-text">{d.evidence}</div> : null}
                {d.evidence_paths.length ? <div className="row wrap" style={{ gap: 8 }}>{d.evidence_paths.map((p) => <ProofThumb key={p} path={p} label="Evidence photo" />)}</div> : null}
              </div>

              {d.advice && (d.is_mine || d.can_advise) ? (
                <div className="card stack"><div className="label">Ombudsman's advice (private)</div><div className="small note-text">{d.advice}</div></div>
              ) : null}

              <div className="timeline">
                {d.agreement ? (
                  <div>
                    <div className="label">Agreed{d.agreed_name ? `, written down by ${d.agreed_name}` : ''}</div>
                    <div className="small note-text">{d.agreement}</div>
                    {d.agreement_amount !== null && d.agreement_amount !== undefined ? <div className="small">The forfeit becomes {money(d.agreement_amount)}{Number(d.agreement_amount) === 0 ? ' (waived)' : ''}.</div> : null}
                    {d.agreement_refund ? <div className="small">The handling fee is refunded.</div> : null}
                    {d.recorded_name ? <div className="tiny muted">Recorded by {d.recorded_name}</div> : null}
                    {d.confirmed_name ? <div className="tiny muted">Confirmed by {d.confirmed_name}</div> : null}
                  </div>
                ) : null}
                {d.findings ? <div><div className="label">Findings and recommendation · {d.findings_name}</div><div className="small note-text">{d.findings}</div></div> : null}
                {d.decided_at ? <div><div className="label">{howDecided} by {d.decided_name}, {fmtDayTime(d.decided_at, tz)}</div><div className="small note-text">{d.decision}</div></div> : null}
                {d.fee_status ? (
                  <div>
                    <div className="label">Handling fee</div>
                    <div className="small">{money(d.fee)} {{ owed: 'owed', paid: 'paid', waived: 'waived', refunded: 'refunded by the Treasurer' }[d.fee_status]}</div>
                  </div>
                ) : null}
              </div>

              <ErrorNote>{error}</ErrorNote>

              {d.can_advise ? (
                <NoteAction label="Your advice (only the member who asked sees it)" placeholder="Is it worth lodging? What evidence would help?"
                  buttons={[['Send advice', (t) => act('give_advice', { p_id: d.id, p_note: t })]]} />
              ) : null}
              {d.can_second ? (
                <div className="actions">
                  <button type="button" className="btn small-btn" onClick={() => act('second_dispute', { p_id: d.id, p_accept: true }, `Second ${d.lodger_name}'s dispute?${d.needs_fee ? ` The ${money(d.fee)} fee goes to ${d.lodger_name}.` : ''}`)}>Second this dispute</button>
                  <button type="button" className="btn small-btn" onClick={() => act('second_dispute', { p_id: d.id, p_accept: false }, 'Decline to second it?')}>Decline</button>
                </div>
              ) : null}
              {d.can_mediate ? (
                <>
                  <NoteAction label="They agreed: write down the resolution" placeholder="What everyone agreed"
                    buttons={[['Record the agreement', (t) => act('record_agreement', {
                      p_id: d.id, p_text: t, p_amount: d.kind === 'forfeit' && amount !== '' ? Number(amount) : null, p_refund: refund,
                    })]]}>
                    {d.kind === 'forfeit' ? (
                      <div className="field">
                        <label className="label" htmlFor="agree-amount">The forfeit becomes ($), blank to leave it at {money(d.disputed_amount)}, 0 to waive it</label>
                        <input id="agree-amount" className="input" inputMode="decimal" value={amount} onChange={(e) => setAmount(e.target.value.replace(/[^0-9.]/g, ''))} />
                      </div>
                    ) : null}
                    {d.fee_status ? <label className="check"><input type="checkbox" checked={refund} onChange={(e) => setRefund(e.target.checked)} />Refund the handling fee</label> : null}
                  </NoteAction>
                  <NoteAction label="No agreement: your findings and recommendation for the Executive" initial={d.findings} placeholder="What you found, and what you recommend"
                    buttons={[['Send to the Executive', (t) => act('report_dispute', { p_id: d.id, p_note: t }), 'Send this to the President and VP to decide?']]} />
                </>
              ) : null}
              {d.can_record ? <button type="button" className="btn" onClick={() => act('record_dispute_agreement', { p_id: d.id })}>Record this agreement (Attorney General)</button> : null}
              {d.can_confirm ? <button type="button" className="btn" onClick={() => act('confirm_agreement', { p_id: d.id }, 'Confirm this agreement? It reduces or waives a forfeit.')}>Confirm the agreement</button> : null}
              {d.can_decide ? (
                <NoteAction label="Verdict (reason)" placeholder="Why you decided this way"
                  buttons={[
                    ['Uphold', (t) => act('decide_dispute', { p_id: d.id, p_uphold: true, p_note: t }), upholdText],
                    ['Dismiss', (t) => act('decide_dispute', { p_id: d.id, p_uphold: false, p_note: t }), dismissText, 'danger'],
                  ]} />
              ) : null}
              {d.can_record_vote ? (
                <NoteAction label="Weighted vote result (points for and against)" placeholder="e.g. Upheld, 12 of 19 points"
                  buttons={[
                    ['Record: upheld', (t) => act('record_vote', { p_id: d.id, p_uphold: true, p_note: t }), upholdText],
                    ['Record: dismissed', (t) => act('record_vote', { p_id: d.id, p_uphold: false, p_note: t }), dismissText, 'danger'],
                  ]} />
              ) : null}
              {d.status === 'decision' && !d.can_decide && state.me.is_admin && d.stage === 'exec' ? <div className="tiny muted">You are part of this dispute, so the other member of the Executive decides it.</div> : null}
              {d.can_dismiss ? <button type="button" className="link-btn center" onClick={dismiss}>Dismiss as frivolous (fee kept)</button> : null}
              {d.can_withdraw ? (
                <button type="button" className="link-btn center" onClick={() => act('withdraw_dispute', { p_id: d.id }, d.status === 'fee' || d.status === 'seconding' ? 'Withdraw this dispute?' : `Withdraw this dispute? A fee that was paid is not refunded.`)}>Withdraw dispute</button>
              ) : null}
              {d.can_delete ? (
                <button type="button" className="link-btn center" onClick={async () => {
                  if (!window.confirm('Delete this draft?')) return;
                  try { await rpc('delete_dispute', { p_id: d.id }); go('disputes'); } catch (e) { setError(e.message); }
                }}>Delete draft</button>
              ) : null}
            </>
          )}
        </>
      ) : null}
    </main>
  );
}
