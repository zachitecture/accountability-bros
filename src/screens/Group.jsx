import React, { useState } from 'react';
import { rpc } from '../api.js';
import { fmtDate, plural } from '../format.js';
import { Avatar, ErrorNote, Head, Icon, Loading, RankIcon, useLoad } from '../ui.jsx';
import Feed from './Feed.jsx';
import { LEAVE_NAME } from './Leave.jsx';

// This season's standings: points (completed weeks), then the current streak.
function Standings() {
  const load = useLoad(() => rpc('get_standings'), []);
  const rows = load.data?.members || [];
  return (
    <div className="stack">
      {load.loading && !load.data ? <Loading /> : null}
      <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote>
      {load.data ? (
        <>
          <div className="cols">
            <span style={{ width: 28 }}>#</span>
            <span className="grow">Member</span>
            <span style={{ width: 60, textAlign: 'right' }}>Points</span>
            <span style={{ width: 48, textAlign: 'right' }}>Streak</span>
          </div>
          {rows.map((r) => (
            <a key={r.id} href={`#/member/${r.id}`} className={`card member${r.is_me ? ' selected' : ''}`}
              aria-label={`Number ${r.place}, ${r.nickname}: ${plural(r.points, 'point')}, ${r.streak} week streak`}>
              <span className={`rank${r.place === 1 && r.points > 0 ? ' first' : ''}`}>{r.place}</span>
              <Avatar path={r.avatar_path} name={r.nickname} size={36} rank={r.tier} />
              <span className="stack grow" style={{ gap: 3 }}>
                <span className="row wrap" style={{ gap: 8 }}>
                  <span className="name" style={{ fontSize: 15 }}>{r.nickname}</span>
                  <RankIcon rank={r.tier} />
                  {r.is_me ? <span className="badge you">You</span> : null}
                </span>
                {r.title ? <span className="tiny muted">{r.title}</span> : null}
              </span>
              <span className="points-col">{r.points}</span>
              <span className="streak-col">
                <span className={`streak-num${r.streak === 0 ? ' zero' : ''}`}>{r.streak}</span>
                <span className="tiny soft">wk</span>
              </span>
            </a>
          ))}
          <div className="small muted center">Season {load.data.season}, until {fmtDate(load.data.season_end)}. 1 point for every week you finish all your goals.</div>
        </>
      ) : null}
    </div>
  );
}

export default function Group({ state }) {
  const [view, setView] = useState('week');
  const load = useLoad(() => rpc('get_group'), []);
  const members = load.data?.members || [];

  return (
    <main className="screen">
      <Head
        eyebrow={`Week of ${fmtDate(state.week_start)}`}
        title="The group"
        side={<div className="small soft">Ends Sun<br />11:59 pm</div>}
      />
      <div className="seg three" role="group" aria-label="What to show">
        <button type="button" aria-pressed={view === 'week'} onClick={() => setView('week')}>Tallies</button>
        <button type="button" aria-pressed={view === 'feed'} onClick={() => setView('feed')}>Feed</button>
        <button type="button" aria-pressed={view === 'board'} onClick={() => setView('board')}>Standings</button>
      </div>

      {view === 'board' ? <Standings /> : null}
      {view === 'feed' ? <Feed state={state} /> : null}
      {view === 'week' && load.loading && !load.data ? <Loading /> : null}
      {view === 'week' ? <ErrorNote onRetry={load.reload}>{load.error}</ErrorNote> : null}

      {view === 'week' && load.data ? (
        <div className="stack">
          <div className="cols">
            <span className="grow">Member</span>
            <span style={{ width: 96, textAlign: 'right' }}>Done</span>
            <span style={{ width: 48, textAlign: 'right' }}>Streak</span>
          </div>
          {members.map((m) => {
            const pct = m.total > 0 ? Math.min(100, Math.round((m.done / m.total) * 100)) : 0;
            return (
              <a key={m.id} href={`#/member/${m.id}`} className={`card member${m.is_me ? ' selected' : ''}`} aria-label={`${m.nickname}: ${m.done} of ${m.total} done, ${m.streak} week streak`}>
                <Avatar path={m.avatar_path} name={m.nickname} size={40} rank={m.rank} />
                <span className="stack grow" style={{ gap: 3 }}>
                  <span className="row wrap" style={{ gap: 8 }}>
                    <span className="name" style={{ fontSize: 15 }}>{m.nickname}</span>
                    <RankIcon rank={m.rank} />
                    {m.is_me ? <span className="badge you">You</span> : null}
                    {m.on_leave ? <span className="badge quiet">{LEAVE_NAME[m.leave_kind] || 'On leave'}</span> : null}
                    {m.flags > 0 ? <span className="badge flag">{m.flags} flagged</span> : null}
                  </span>
                  {m.title ? <span className="tiny muted">{m.title}</span> : null}
                  {m.total === 0 && !m.on_leave ? <span className="tiny muted">Nothing declared</span> : null}
                  {m.extras > 0 ? <span className="tiny gold">+{m.extras} extra</span> : null}
                </span>
                <span className="done-col">
                  <span>{m.done} / {m.total}</span>
                  <span className="track" aria-hidden="true"><i style={{ width: `${pct}%` }} /></span>
                </span>
                <span className="streak-col">
                  <span className={`streak-num${m.streak === 0 ? ' zero' : ''}`}>{m.streak}</span>
                  <span className="tiny soft">wk</span>
                </span>
              </a>
            );
          })}
          {members.length === 1 ? <div className="notice">You are the only one here so far. Share the join code from the More tab.</div> : null}
        </div>
      ) : null}

      {view === 'week' ? <div className="small muted center">A streak is weeks in a row with every goal met.</div> : null}
      <a className="btn primary push" href="#/log"><Icon name="plus" color="var(--accent-ink)" width={2.6} />Log activity</a>
    </main>
  );
}
