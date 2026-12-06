import React, { useEffect, useMemo, useRef, useState } from 'react';
import { rpc, uploadProof } from '../api.js';
import { compressPhoto, makeStamp, mirrorPhoto } from '../image.js';
import { CATEGORY_LABEL, addDays, fmtDate, fmtDayTime, fmtDuration, localDate, money, mondayOf, zonedMoment } from '../format.js';
import { ErrorNote, Head, Icon, Loading, Tick, avatarBlob, useLoad } from '../ui.jsx';
import { TIERS } from '../rank.js';

const EXTRA_QUICK = [
  ['Walk', 'physical'], ['Run', 'physical'], ['Gym', 'physical'], ['Hike', 'physical'], ['Ride', 'physical'],
  ['Swim', 'physical'], ['Sport', 'physical'], ['Stretching', 'recovery'],
];

function canShareFiles() {
  try {
    const probe = new File([new Blob(['x'], { type: 'image/jpeg' })], 'x.jpg', { type: 'image/jpeg' });
    return Boolean(navigator.canShare && navigator.canShare({ files: [probe] }));
  } catch {
    return false;
  }
}

function slug(s) {
  return String(s).toLowerCase().replace(/[^a-z0-9]+/g, '-').replace(/^-|-$/g, '') || 'activity';
}

// "Today", "Yesterday", or "Sat 5 Dec".
function dayName(d, today) {
  if (d === today) return 'Today';
  if (d === addDays(today, -1)) return 'Yesterday';
  return fmtDate(d);
}

export default function Log({ state }) {
  // The week shown: this week, or last week when logging one of its Days on a Monday (Clause 14).
  const [weekOf, setWeekOf] = useState(null);
  const week = useLoad(() => rpc('get_week', weekOf ? { p_week: weekOf } : {}), [weekOf]);
  const [day, setDay] = useState(null); // the Day it was done: null means today
  const [finish, setFinish] = useState(''); // "HH:MM", the time they finished, for an earlier Day
  const [goalId, setGoalId] = useState(null);
  const [hours, setHours] = useState('');
  const [minutes, setMinutes] = useState('');
  const [photo, setPhoto] = useState(null); // { blob, url }
  const [selfie, setSelfie] = useState(null); // { blob, url }, optional
  const [note, setNote] = useState('');
  const [extraMode, setExtraMode] = useState(false); // logging something that is not one of this week's goals
  const [extraName, setExtraName] = useState('');
  const [extraCat, setExtraCat] = useState('physical');
  const [did, setDid] = useState(''); // for a general goal: what they actually did
  const [busy, setBusy] = useState('');
  const [error, setError] = useState('');
  const [result, setResult] = useState(null); // { log, blob, url, fileName }
  const fileRef = useRef(null);
  const libraryRef = useRef(null);
  const selfieRef = useRef(null);
  const minutesRef = useRef(null);
  const shareable = useMemo(canShareFiles, []);

  const tz = state.me.timezone;
  const today = week.data ? week.data.today || localDate(state.now || new Date().toISOString(), tz) : null;
  const logFrom = week.data?.log_from || today;
  const chosen = day || today;
  const earlier = Boolean(today && chosen !== today);
  // Every Day that can be logged right now, most recent first.
  const days = [];
  if (today && logFrom) for (let d = today; d >= logFrom; d = addDays(d, -1)) days.push(d);
  // While another week loads, show nothing from the old one.
  const weekReady = Boolean(week.data && chosen && week.data.week_start === mondayOf(chosen));
  const goals = weekReady ? week.data.goals || [] : [];
  const thisWeek = !week.data || week.data.week_start === week.data.current_week;
  const done = goals.reduce((n, g) => n + g.done, 0);
  const total = goals.reduce((n, g) => n + g.target, 0);
  const open = goals.filter((g) => g.done < g.target);
  const selected = extraMode ? null : (open.find((g) => g.id === goalId) || open[0] || null);
  const category = extraMode ? extraCat : (selected ? selected.category : 'physical');
  const minMinutes = state.settings.min_physical_minutes;
  const entered = hours !== '' || minutes !== '';
  const mins = Number(hours || 0) * 60 + Number(minutes || 0);
  const short = !extraMode && category === 'physical' && entered && mins <= minMinutes;
  // Clause 15(a): the same activity a second time on one Day only counts if declared or approved first.
  const doingName = selected ? (selected.generic ? did.trim() : selected.activity) : '';
  const doing = doingName.toLowerCase();
  const already = ((weekReady && week.data.counted_days?.[chosen]) || []).filter((a) => a === doing).length;
  const secondOk = selected && ((selected.doubles && already === 1) || ((weekReady && week.data.doubles_days?.[chosen]) || []).includes(doing));
  const secondNotCounted = !extraMode && doing && already > 0 && !secondOk;
  // Clause 17(c): proof more than 24 hours after finishing is late. The app decides when you log;
  // this is only the warning before you do.
  // The app's clock, not the phone's: how far apart they were when this week loaded.
  const skew = useMemo(() => (week.data && week.data.now ? Date.parse(week.data.now) - Date.now() : 0), [week.data]);
  const late = earlier && !extraMode && !secondNotCounted
    && (chosen < addDays(today, -1) || (finish !== '' && Date.now() + skew - zonedMoment(chosen, finish, tz).getTime() > 24 * 3600 * 1000));

  function pickDay(d) {
    setDay(d === today ? null : d);
    setFinish('');
    setGoalId(null);
    setError('');
    const mon = mondayOf(d);
    setWeekOf(mon === week.data.current_week ? null : mon);
  }

  useEffect(() => () => { if (photo) URL.revokeObjectURL(photo.url); }, [photo]);
  useEffect(() => () => { if (selfie) URL.revokeObjectURL(selfie.url); }, [selfie]);

  async function pickPhoto(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setBusy('Preparing photo…');
    try {
      const blob = await compressPhoto(file);
      setPhoto({ blob, url: URL.createObjectURL(blob), at: new Date().toISOString() });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  async function pickSelfie(e) {
    const file = e.target.files && e.target.files[0];
    e.target.value = '';
    if (!file) return;
    setError('');
    setBusy('Preparing selfie…');
    try {
      // Mirrored to match the camera preview, which is what people expect to see.
      const blob = await mirrorPhoto(await compressPhoto(file, 900));
      setSelfie({ blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  // For phones that already save selfies mirrored: flip it back.
  async function flipSelfie() {
    setError('');
    try {
      const blob = await mirrorPhoto(selfie.blob);
      setSelfie({ blob, url: URL.createObjectURL(blob) });
    } catch (err) {
      setError(err.message);
    }
  }

  async function stampIt() {
    setError('');
    if (!extraMode && !selected) return;
    if (extraMode && !extraName.trim()) { setError('Say what you did.'); return; }
    if (!extraMode && selected.generic && !did.trim()) { setError(`Say what you did for "${selected.activity}".`); return; }
    if (earlier && !finish) { setError('Say what time you finished.'); return; }
    if (!Number.isInteger(mins) || mins < 1) { setError('Enter how long it took.'); return; }
    if (mins > 1440) { setError('That is more than a day. Check the hours and minutes.'); return; }
    if (!photo) { setError('Add a proof photo first.'); return; }
    try {
      setBusy('Uploading photo…');
      const path = await uploadProof(state.me.id, photo.blob);
      setBusy('Logging…');
      const when = { p_day: earlier ? chosen : null, p_time: earlier ? finish : null };
      const log = extraMode
        ? await rpc('log_extra', { p_activity: extraName.trim(), p_category: extraCat, p_duration: mins, p_photo_path: path, p_note: note, ...when })
        : await rpc('log_activity', { p_goal_id: selected.id, p_duration: mins, p_photo_path: path, p_note: note, p_activity: selected.generic ? did.trim() : null, ...when });
      setBusy('Stamping…');
      const blob = await makeStamp(photo.blob, log, selfie ? selfie.blob : null, await avatarBlob(log.avatar_path));
      const fileName = log.extra
        ? `${slug(log.nickname)}-${slug(log.activity)}-extra.jpg`
        : `${slug(log.nickname)}-${slug(log.activity)}-${log.done}-of-${log.total}.jpg`;
      setResult({ log, blob, url: URL.createObjectURL(blob), fileName });
      window.scrollTo(0, 0);
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  function save() {
    const a = document.createElement('a');
    a.href = result.url;
    a.download = result.fileName;
    document.body.appendChild(a);
    a.click();
    a.remove();
  }

  async function share() {
    const file = new File([result.blob], result.fileName, { type: 'image/jpeg' });
    if (!shareable) { save(); return; }
    try {
      await navigator.share({ files: [file] });
    } catch (err) {
      if (err && err.name !== 'AbortError') save();
    }
  }

  function reset() {
    if (result) URL.revokeObjectURL(result.url);
    setResult(null);
    setPhoto(null);
    setSelfie(null);
    setNote('');
    setExtraMode(false);
    setExtraName('');
    setExtraCat('physical');
    setDid('');
    setHours('');
    setMinutes('');
    setGoalId(null);
    setError('');
    setDay(null);
    setFinish('');
    if (weekOf) setWeekOf(null); else week.reload();
  }

  async function undo() {
    setError('');
    setBusy('Undoing…');
    try {
      await rpc('undo_log', { p_log_id: result.log.id });
      reset();
    } catch (err) {
      setError(err.message);
    } finally {
      setBusy('');
    }
  }

  // ---- after logging: the stamp, ready to share
  if (result) {
    const { log } = result;
    const left = log.total - log.done;
    const lastWeek = log.week_start && week.data && log.week_start !== week.data.current_week;
    return (
      <main className="screen">
        <Head eyebrow={log.extra ? 'Extra activity' : left === 0 ? 'Week complete' : `${left} to go ${lastWeek ? 'that' : 'this'} week`} title="Your stamp" side={<div className="big-num">{log.done} / {log.total}</div>} />
        <img className="stamp-img" src={result.url} alt={`${log.nickname}, ${log.activity}, ${fmtDuration(log.duration_min)}, ${log.extra ? 'extra' : `${log.done} of ${log.total}`}`} />
        <div className="stack">
          <Tick>Saved to your record</Tick>
          {log.done_at && log.done_at !== log.logged_at
            ? <Tick>Done {fmtDayTime(log.done_at, log.timezone)}. Logged {fmtDayTime(log.logged_at, log.timezone)}, by the app's clock</Tick>
            : <Tick>Time set by the app: {fmtDayTime(log.logged_at, log.timezone)}</Tick>}
          {lastWeek ? <Tick>Counts for last week, the week of {fmtDate(log.week_start, false)}</Tick> : null}
          {log.late_proof
            ? <Tick warn>{log.late_fee > 0
              ? `Late proof: ${money(log.late_fee)} goes in the Kitty, as it was logged more than 24 hours after you finished (Clause 17(c)). It still counts.`
              : `Late proof, logged more than 24 hours after you finished (Clause 17(c)). It still counts. No fee: you've reached the ${money(log.weekly_cap)} cap for that week.`}</Tick>
            : null}
          {log.extra && !log.flag_same_day ? <Tick>An extra, so your weekly tally stays at {log.done} / {log.total}</Tick> : null}
          {log.week_completed ? <Tick>Every goal done {lastWeek ? 'that' : 'this'} week: +1 point</Tick> : null}
          {log.ranked_up && log.style ? <Tick>You reached {TIERS[log.style.rank].name}! See what it unlocks under More, Rewards.</Tick> : null}
          {log.extra ? null : log.flag_short
            ? <Tick warn>{fmtDuration(log.duration_min)} is not over the {log.min_physical_minutes} minute minimum, so it is flagged for the group</Tick>
            : log.category === 'physical' ? <Tick>{fmtDuration(log.duration_min)}, over the {log.min_physical_minutes} minute minimum</Tick> : null}
          {log.flag_same_day ? <Tick>Doesn't count: same activity twice in one Day (Clause 15(a)). It's on your record as an extra, and your tally stays at {log.done} / {log.total}.</Tick> : null}
          {log.double_ok ? <Tick>A second {log.activity} that Day that counts: declared on Monday or approved first</Tick> : null}
        </div>
        <ErrorNote>{error}</ErrorNote>
        <div className="stack push">
          <button type="button" className="btn primary" onClick={share}>
            <Icon name="share" color="var(--accent-ink)" width={2.4} />
            {shareable ? 'Share to the chat' : 'Save the image'}
          </button>
          {shareable ? <div className="small muted center">Your phone's share menu opens. Pick Messenger, then the group.</div> : <div className="small muted center">Then send it to the group chat from your photos.</div>}
          <button type="button" className="btn" onClick={reset}>{left === 0 ? 'Done' : 'Log another'}</button>
          <button type="button" className="link-btn center" onClick={undo} disabled={Boolean(busy)}>{busy || 'Made a mistake? Undo this entry'}</button>
        </div>
      </main>
    );
  }

  const head = (
    <Head
      eyebrow={`Week of ${fmtDate(chosen ? mondayOf(chosen) : state.week_start)}`}
      title="Log activity"
      side={total > 0 ? <><div className="big-num">{done} / {total}</div><div className="tiny muted">done so far</div></> : null}
    />
  );

  if (week.loading && !week.data) return <main className="screen">{head}<Loading /></main>;
  if (week.error && !week.data) return <main className="screen">{head}<ErrorNote onRetry={week.reload}>{week.error}</ErrorNote></main>;

  // Which Day it was done (Clause 14). Today unless they pick an earlier one; on a Monday that
  // includes last week's Days until 11:59 pm.
  const dayPicker = (
    <div className="stack">
      <div className="label" id="day-label">When did you do it?</div>
      <div className="chips" role="group" aria-labelledby="day-label">
        {days.map((d) => (
          <button key={d} type="button" className={`chip${d === chosen ? ' on' : ''}`} aria-pressed={d === chosen} onClick={() => pickDay(d)}>
            {dayName(d, today)}
          </button>
        ))}
      </div>
      {logFrom < (week.data.current_week || logFrom)
        ? <div className="tiny muted">Last week's Days stay open until 11:59 pm tonight, then they lock (Clause 14).</div>
        : null}
      {earlier ? (
        <div className="field">
          <label className="label" htmlFor="finish">What time did you finish on {fmtDate(chosen)}?</label>
          <input id="finish" className="input" type="time" value={finish} onChange={(e) => setFinish(e.target.value)} style={{ maxWidth: 180 }} />
          <div className="tiny muted">Proof posted within 24 hours of finishing is on time. Later still counts, with a {money(state.settings.late_proof_fee)} late proof fee (Clause 17(c)).</div>
        </div>
      ) : null}
    </div>
  );

  const extraButton = (cls = 'btn') => (
    <button type="button" className={cls} onClick={() => setExtraMode(true)}>
      <Icon name="plus" size={16} width={2.6} color={cls.includes('primary') ? 'var(--accent-ink)' : 'currentColor'} />Log something extra
    </button>
  );

  if (!weekReady) return <main className="screen">{head}{dayPicker}<Loading /></main>;

  if (goals.length === 0 && !extraMode) {
    return (
      <main className="screen">
        {head}
        {days.length > 1 ? dayPicker : null}
        <div className="card stack">
          <div className="name">{thisWeek ? 'No goals declared this week' : `No goals declared for the week of ${fmtDate(week.data.week_start, false)}`}</div>
          <div className="sub">
            {!thisWeek
              ? week.data.on_leave ? 'You were on leave that week, so nothing was required.' : 'There is nothing from that week to log against. You can still log something extra.'
              : week.data.on_leave
              ? 'You are on leave this week, so nothing is required. No forfeit applies.'
              : state.missed
              ? 'You missed Monday\'s deadline. You can still declare this week for a late fee, repeat your last Full Week for free, or take the week as Unpaid Leave.'
              : state.locked
              ? 'This week locked on Monday night with nothing declared. You can set next week\'s goals now.'
              : state.grace
                ? 'You joined part-way through the week. You have 24 hours from joining to set this week\'s goals, then you can log them here.'
                : 'Declare what you are aiming for this week, then come back here to log it.'}
          </div>
        </div>
        {thisWeek ? <a className="btn primary" href="#/goals">{state.locked && !state.missed ? 'Set next week\'s goals' : 'Declare this week'}</a> : null}
        {extraButton()}
      </main>
    );
  }

  if (open.length === 0 && !extraMode) {
    return (
      <main className="screen">
        {head}
        {days.length > 1 ? dayPicker : null}
        <div className="card selected row">
          <Icon name="circleCheck" size={40} color="var(--accent)" width={2} />
          <div className="stack" style={{ gap: 3 }}>
            <div className="name">Every goal met</div>
            <div className="sub">All {total} done for the week of {fmtDate(week.data.week_start, false)}.</div>
          </div>
        </div>
        {extraButton('btn primary')}
        <div className="small muted center">Extras go on your record and the feed, not your tally.</div>
        <a className="btn" href="#/group">See the group</a>
      </main>
    );
  }

  return (
    <main className="screen">
      {head}

      {dayPicker}

      <div className="stack">
        <div className="label">Which one did you do?</div>
        {goals.map((g) => {
          const isDone = g.done >= g.target;
          const isSel = selected && selected.id === g.id;
          return (
            <button key={g.id} type="button" className={`card card-btn${isSel ? ' selected' : ''}`} aria-pressed={Boolean(isSel)} disabled={isDone} onClick={() => { setGoalId(g.id); setExtraMode(false); }}>
              <span className="stack" style={{ gap: 3 }}>
                <span className="name">{g.activity}</span>
                <span className="sub">{isDone ? `All ${g.target} done` : `${g.done} of ${g.target} done`}{g.generic ? ' · general goal' : ''}</span>
              </span>
              <Icon name={isSel || isDone ? 'circleCheck' : 'circle'} size={24} color={isSel ? 'var(--accent)' : 'var(--dim)'} />
            </button>
          );
        })}
        <button type="button" className={`card card-btn${extraMode ? ' selected' : ''}`} aria-pressed={extraMode} onClick={() => setExtraMode(true)}>
          <span className="stack" style={{ gap: 3 }}>
            <span className="name">Something extra</span>
            <span className="sub">Not one of your goals, so it doesn't count toward your tally.</span>
          </span>
          <Icon name={extraMode ? 'circleCheck' : 'plus'} size={24} color={extraMode ? 'var(--accent)' : 'var(--dim)'} />
        </button>
      </div>

      {!extraMode && selected && selected.generic ? (
        <div className="stack">
          <div className="field">
            <label className="label" htmlFor="did">What did you do for "{selected.activity}"?</label>
            <input id="did" className="input" maxLength={40} placeholder="e.g. Swim" value={did} onChange={(e) => setDid(e.target.value)} />
          </div>
          <div className="chips">
            {EXTRA_QUICK.filter(([, c]) => c === selected.category).map(([a]) => (
              <button key={a} type="button" className={`chip${did === a ? ' on' : ''}`} aria-pressed={did === a} onClick={() => setDid(a)}>{a}</button>
            ))}
          </div>
          <div className="tiny muted">General goal: different activities each count, even on the same day.</div>
        </div>
      ) : null}

      {secondNotCounted ? (
        <div className="notice" role="status">
          <strong>Doesn't count: same activity twice in one Day (Clause 15(a)).</strong> You've already logged a {doingName} {earlier ? `on ${fmtDate(chosen)}` : 'today'}. You can still save it: it goes on your record as an extra. A second one only counts if you declared double sessions on Monday, or the President or VP approved it first.
          {earlier ? null : <div style={{ marginTop: 8 }}><a className="btn small-btn" href="#/goals">Ask first</a></div>}
          {selected && !selected.generic ? <div className="tiny muted" style={{ marginTop: 8 }}>Did something different, like a ride and then a run? Only a general goal tells them apart. If "{selected.activity}" should be one, ask the Executive to fix it.</div> : null}
        </div>
      ) : null}

      {late ? (
        <div className="notice error" role="status">
          <strong>Late proof: {money(state.settings.late_proof_fee)} (Clause 17(c)).</strong> This is more than 24 hours after you finished. It still counts, and the fee goes in the Kitty when you log it.
        </div>
      ) : null}

      {extraMode ? (
        <div className="stack">
          <div className="field">
            <label className="label" htmlFor="extra-name">What did you do?</label>
            <input id="extra-name" className="input" maxLength={40} placeholder="e.g. Hike" value={extraName} onChange={(e) => setExtraName(e.target.value)} />
          </div>
          <div className="chips">
            {EXTRA_QUICK.map(([a, c]) => (
              <button key={a} type="button" className={`chip${extraName === a ? ' on' : ''}`} aria-pressed={extraName === a} onClick={() => { setExtraName(a); setExtraCat(c); }}>{a}</button>
            ))}
          </div>
          <div className="field">
            <label className="label" htmlFor="extra-type">Type</label>
            <select id="extra-type" className="select" value={extraCat} onChange={(e) => setExtraCat(e.target.value)}>
              {Object.entries(CATEGORY_LABEL).map(([v, l]) => <option key={v} value={v}>{l}</option>)}
            </select>
                      </div>
        </div>
      ) : null}

      <fieldset className="stack plain">
        <legend className="label">How long?</legend>
        <div className="row" style={{ alignItems: 'flex-start', gap: 10 }}>
          <div className="stack center" style={{ gap: 4 }}>
            <input id="hours" aria-label="Hours" className="input num time" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={2} placeholder="0" value={hours}
              onChange={(e) => {
                const v = e.target.value.replace(/[^0-9]/g, '');
                setHours(v);
                if (v.length === 2 && minutesRef.current) minutesRef.current.focus();
              }} />
            <span className="tiny muted">hours</span>
          </div>
          <span className="time-colon" aria-hidden="true">:</span>
          <div className="stack center" style={{ gap: 4 }}>
            <input id="minutes" ref={minutesRef} aria-label="Minutes" className="input num time" type="text" inputMode="numeric" pattern="[0-9]*" maxLength={3} placeholder="00" value={minutes}
              onChange={(e) => setMinutes(e.target.value.replace(/[^0-9]/g, ''))} />
            <span className="tiny muted">minutes</span>
          </div>
          {entered && mins > 0 ? <span className="soft time-total">{fmtDuration(mins)}</span> : null}
        </div>
        {!extraMode && category === 'physical' && entered ? (
          short
            ? <div className="row small warn" style={{ gap: 8 }}><Icon name="flag" size={16} color="var(--warn)" />Not over the {minMinutes} minute minimum. It will be flagged.</div>
            : <div className="row small gold" style={{ gap: 8 }}><Icon name="check" size={16} color="var(--accent)" width={2.6} />Over the {minMinutes} minute minimum for Physical</div>
        ) : null}
      </fieldset>

      <div className="stack">
        <div className="label">Proof photo</div>
        <input ref={fileRef} className="sr" type="file" accept="image/*" capture="environment" onChange={pickPhoto} aria-label="Take a proof photo" tabIndex={-1} />
        <input ref={libraryRef} className="sr" type="file" accept="image/*" onChange={pickPhoto} aria-label="Choose a proof photo" tabIndex={-1} />
        {photo ? (
          <div className="card photo-pick" style={{ padding: 12 }}>
            <img className="thumb" src={photo.url} alt="Your proof photo" />
            <div className="stack grow" style={{ gap: 3 }}>
              <span className="name" style={{ fontSize: 15 }}>Photo added</span>
              <span className="sub">{earlier ? 'The stamp shows the Day you did it, and when you logged it.' : 'The time on the stamp comes from the app when you log.'}</span>
            </div>
            <div className="stack" style={{ gap: 6 }}>
              <button type="button" className="btn small-btn" onClick={() => fileRef.current.click()}>Retake</button>
              <button type="button" className="btn small-btn" onClick={() => libraryRef.current.click()}>Choose</button>
            </div>
          </div>
        ) : (
          <>
            <button type="button" className="btn dashed" style={{ minHeight: 72 }} onClick={() => fileRef.current.click()}>
              <Icon name="camera" size={22} width={1.800} />
              Take photo
            </button>
            <button type="button" className="btn" onClick={() => libraryRef.current.click()}>Choose from your photos</button>
            <div className="tiny muted">{earlier ? 'Use a photo or screenshot from that Day, like Strava or your watch.' : 'A screenshot from Strava or your watch works too.'} Proof must be from the time of the activity (Clause 14).</div>
          </>
        )}
      </div>

      <div className="stack">
        <div className="label">Selfie (optional)</div>
        <input ref={selfieRef} className="sr" type="file" accept="image/*" capture="user" onChange={pickSelfie} aria-label="Take a selfie" tabIndex={-1} />
        {selfie ? (
          <div className="card photo-pick" style={{ padding: 12 }}>
            <img className="thumb" src={selfie.url} alt="Your selfie" />
            <div className="stack grow" style={{ gap: 3 }}>
              <span className="name" style={{ fontSize: 15 }}>Selfie added</span>
              <span className="sub">This is how it goes on your stamp. Wrong way round? Tap Flip.</span>
            </div>
            <div className="stack" style={{ gap: 6 }}>
              <button type="button" className="btn small-btn" onClick={flipSelfie}>Flip</button>
              <button type="button" className="btn small-btn" onClick={() => setSelfie(null)}>Remove</button>
            </div>
          </div>
        ) : (
          <button type="button" className="btn dashed" onClick={() => selfieRef.current.click()}>
            <Icon name="plus" size={16} width={2.6} />
            Add a selfie to the stamp
          </button>
        )}
      </div>

      <div className="field">
        <label className="label" htmlFor="log-note">Note (optional, only you see it)</label>
        <textarea id="log-note" className="textarea" style={{ minHeight: 64 }} maxLength={500} placeholder="e.g. Squat 100 kg x 5, felt strong" value={note} onChange={(e) => setNote(e.target.value)} />
        <div className="tiny muted">Not on the stamp and not shown to the group.</div>
      </div>

      <ErrorNote>{error}</ErrorNote>

      <button type="button" className="btn primary push" onClick={stampIt} disabled={Boolean(busy)}>
        {busy || <>Stamp it <Icon name="arrow" color="var(--accent-ink)" width={2.6} /></>}
      </button>
    </main>
  );
}
