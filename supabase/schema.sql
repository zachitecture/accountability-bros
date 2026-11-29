-- Accountability Bros: database setup
-- Paste this whole file into the Supabase SQL editor and run it once.
-- It is safe to run again later (it only adds what is missing and refreshes the rules).
--
-- How it is locked down:
--   * Every table has row level security switched on with NO policies, and all
--     direct access is revoked. Nobody can read or write a table directly.
--   * The app only talks to the functions below. Each one checks who is calling
--     and what they are allowed to do.
--   * Times always come from the server (app_now), never from a member's phone.

-- ---------------------------------------------------------------- tables ---

create table if not exists public.settings (
  id int primary key default 1 check (id = 1),
  group_name text not null default 'Accountability Bros',
  min_goals int not null default 3,
  min_physical_minutes int not null default 25,
  forfeit_per_member numeric(10,2) not null default 5,
  forfeit_due_days int not null default 10,
  join_code text not null default upper(substr(md5(random()::text || clock_timestamp()::text), 1, 8))
);
insert into public.settings (id) values (1) on conflict (id) do nothing;
-- Lets someone who joins after the Monday lock still set goals for that first week.
alter table public.settings add column if not exists first_week_grace boolean not null default true;
-- A week counts as a leave week when approved leave covers at least this many of its days.
alter table public.settings add column if not exists leave_min_days int not null default 4;
-- Clause 13: the handling fee for lodging a dispute, and how many days there are to lodge one.
alter table public.settings add column if not exists dispute_fee numeric(10,2) not null default 15;
alter table public.settings add column if not exists dispute_days int not null default 7;
-- Ranks: completed weeks count from this Monday. Seasons are this many weeks long; at the start
-- of a new season a member keeps this share of their points, up to season_keep_points.
alter table public.settings add column if not exists rewards_start date not null default '2026-11-23';
alter table public.settings add column if not exists season_weeks int not null default 13;
alter table public.settings add column if not exists season_keep_pct int not null default 50;
alter table public.settings add column if not exists season_keep_max int not null default 100; -- from when ranks were hours; unused
alter table public.settings add column if not exists season_keep_points int not null default 9;

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  nickname text not null,
  title text not null default '',
  timezone text not null default 'Australia/Melbourne',
  eligible boolean not null default true,
  is_admin boolean not null default false,
  can_manage_kitty boolean not null default false,
  active boolean not null default true,
  sort_order int,
  joined_at timestamptz not null default now()
);
-- Offices the app gives powers to: the Ombudsman advises on and inquires into disputes,
-- and the Attorney-General can lodge a dispute without a seconder.
alter table public.profiles add column if not exists is_ombudsman boolean not null default false;
alter table public.profiles add column if not exists is_attorney boolean not null default false;
-- Profile picture, stored in the private photo store under the member's own folder.
alter table public.profiles add column if not exists avatar_path text;
-- Stamp style: bar colour, frame, and what shows beside the name ('rank', 'none' or a badge).
alter table public.profiles add column if not exists stamp_bar text not null default 'forest';
alter table public.profiles add column if not exists stamp_frame text not null default 'none';
alter table public.profiles add column if not exists stamp_tag text not null default 'rank';

create table if not exists public.goals (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null,
  activity text not null,
  category text not null check (category in ('physical', 'lifestyle', 'recovery')),
  target int not null check (target between 1 and 14),
  position int not null default 0,
  created_at timestamptz not null default now()
);
create index if not exists goals_user_week on public.goals (user_id, week_start);
-- True when the app copied the goals over from the week before (see roll_goals).
alter table public.goals add column if not exists carried boolean not null default false;

create table if not exists public.week_notes (
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null,
  reason text not null,
  primary key (user_id, week_start)
);

create table if not exists public.logs (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  goal_id uuid not null references public.goals (id) on delete restrict,
  week_start date not null,
  local_day date not null,
  duration_min int not null,
  photo_path text not null unique,
  flag_short boolean not null default false,
  flag_same_day boolean not null default false,
  logged_at timestamptz not null default now()
);
create index if not exists logs_user_week on public.logs (user_id, week_start);
-- A private note: only the member who logged the session ever sees it. Never on the stamp.
alter table public.logs add column if not exists note text not null default '';
-- Extras: a session that is not one of the member's goals. It has no goal, carries its own
-- activity name and type, never counts toward the weekly tally, and does count toward the
-- leaderboard when it is physical.
alter table public.logs add column if not exists extra boolean not null default false;
alter table public.logs add column if not exists activity text;
alter table public.logs add column if not exists category text;
alter table public.logs alter column goal_id drop not null;
alter table public.logs drop constraint if exists logs_extra_shape;
alter table public.logs add constraint logs_extra_shape check (
  (extra and goal_id is null and activity is not null and category in ('physical', 'lifestyle', 'recovery'))
  or (not extra and goal_id is not null));
create index if not exists logs_goal on public.logs (goal_id);

create table if not exists public.ledger (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('forfeit', 'fee', 'other')),
  week_start date,
  amount numeric(10,2) not null check (amount > 0),
  note text not null default '',
  status text not null default 'owed' check (status in ('owed', 'paid')),
  due_date date,
  created_at timestamptz not null default now(),
  created_by uuid references public.profiles (id) on delete set null,
  paid_at timestamptz,
  paid_marked_by uuid references public.profiles (id) on delete set null
);
-- 'waived' = cancelled after a successful dispute (refund it if it was already paid).
alter table public.ledger drop constraint if exists ledger_status_check;
alter table public.ledger add constraint ledger_status_check check (status in ('owed', 'paid', 'waived'));
create unique index if not exists ledger_one_forfeit_per_week
  on public.ledger (user_id, week_start) where kind = 'forfeit';

-- Reactions on the activity feed: one per member per activity (a heart, or "hmm").
create table if not exists public.log_reactions (
  log_id uuid not null references public.logs (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null,
  created_at timestamptz not null default now(),
  primary key (log_id, user_id)
);
-- There were three reactions at first; "like" is now folded into the heart.
alter table public.log_reactions drop constraint if exists log_reactions_kind_check;
update public.log_reactions set kind = 'love' where kind = 'like';
alter table public.log_reactions add constraint log_reactions_kind_check check (kind in ('love', 'hmm'));
alter table public.log_reactions enable row level security;
revoke all on table public.log_reactions from anon, authenticated;

-- A week the Kitty managers have excused (leave, illness and so on).
create table if not exists public.week_rulings (
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null,
  note text not null default '',
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz not null default now(),
  primary key (user_id, week_start)
);

-- Leave under Clause 9 of the Terms. "approved_until" is the last day that counts:
--   annual leave, and sick leave of up to 7 days: the whole request
--   sick leave over 7 days: the first 7 days, until the Executive approves the rest
create table if not exists public.leave_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('annual', 'sick')),
  start_date date not null,
  end_date date not null,
  approved_until date not null,
  status text not null default 'approved' check (status in ('approved', 'pending', 'declined')),
  note text not null default '',
  created_at timestamptz not null default now(),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  check (end_date >= start_date)
);
create index if not exists leave_requests_user on public.leave_requests (user_id, start_date);
alter table public.leave_requests enable row level security;
revoke all on table public.leave_requests from anon, authenticated;

-- Swaps: after the Monday lock, a member can ask to swap one session of a goal for a
-- different activity. The Executive approves or declines; an approved swap moves one
-- session from the old goal to the new one, so the week's total stays the same.
create table if not exists public.goal_swaps (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null,
  from_goal uuid references public.goals (id) on delete set null,
  from_activity text not null,
  to_activity text not null,
  to_category text not null check (to_category in ('physical', 'lifestyle', 'recovery')),
  note text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  created_at timestamptz not null default now()
);
create index if not exists goal_swaps_user_week on public.goal_swaps (user_id, week_start);
alter table public.goal_swaps enable row level security;
revoke all on table public.goal_swaps from anon, authenticated;

-- Notices of Dispute under Clause 13.
--   draft      being written; only the member writing it can see it
--   advice     a draft sent to the Ombudsman for advice before lodging
--   seconding  lodged, waiting for the chosen member to second it
--   open       lodged (and seconded if needed); the fee is owed; the Ombudsman inquires
--   upheld / dismissed / withdrawn   closed
create table if not exists public.disputes (
  id uuid primary key default gen_random_uuid(),
  lodger uuid not null references public.profiles (id) on delete cascade,
  kind text not null check (kind in ('forfeit', 'log', 'goals', 'other')),
  ledger_id uuid references public.ledger (id) on delete set null,
  log_id uuid references public.logs (id) on delete set null,
  goals_week date,
  subject_user uuid references public.profiles (id) on delete set null,
  subject_label text not null default '',
  ref_at timestamptz,
  standing text not null default 'affected' check (standing in ('affected', 'seconded', 'attorney')),
  grounds text not null default '',
  evidence text not null default '',
  evidence_paths text[] not null default '{}',
  status text not null default 'draft' check (status in ('draft', 'advice', 'seconding', 'open', 'upheld', 'dismissed', 'withdrawn')),
  seconder uuid references public.profiles (id) on delete set null,
  seconded_at timestamptz,
  seconder_declined text not null default '',
  advice text not null default '',
  advice_by uuid references public.profiles (id) on delete set null,
  advice_at timestamptz,
  findings text not null default '',
  findings_by uuid references public.profiles (id) on delete set null,
  findings_at timestamptz,
  decision text not null default '',
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  fee_entry uuid references public.ledger (id) on delete set null,
  lodged_at timestamptz,
  created_at timestamptz not null default now(),
  updated_at timestamptz not null default now()
);
create index if not exists disputes_lodger on public.disputes (lodger);
alter table public.disputes enable row level security;
revoke all on table public.disputes from anon, authenticated;

alter table public.settings enable row level security;
alter table public.profiles enable row level security;
alter table public.goals enable row level security;
alter table public.week_notes enable row level security;
alter table public.logs enable row level security;
alter table public.ledger enable row level security;
alter table public.week_rulings enable row level security;

revoke all on table public.settings, public.profiles, public.goals, public.week_notes,
  public.logs, public.ledger, public.week_rulings from anon, authenticated;

-- --------------------------------------------------------------- helpers ---

-- The one clock the whole app uses.
create or replace function public.app_now() returns timestamptz
language sql stable as $$ select now() $$;

create or replace function public.safe_tz(p text) returns text
language plpgsql stable as $$
begin
  if p is null or btrim(p) = '' then return 'Australia/Melbourne'; end if;
  perform now() at time zone p;
  return p;
exception when others then
  return 'Australia/Melbourne';
end $$;

-- The Monday that starts the week containing "now" in the given time zone.
create or replace function public.week_of(p_tz text) returns date
language sql stable set search_path = public as $$
  select date_trunc('week', public.app_now() at time zone p_tz)::date
$$;

-- Goals for a week lock when Monday ends (Tuesday 12:00am) in the member's time zone.
create or replace function public.lock_at(p_week date, p_tz text) returns timestamptz
language sql stable as $$
  select ((p_week + 1)::timestamp at time zone p_tz)
$$;

create or replace function public.me() returns public.profiles
language plpgsql stable security definer set search_path = public as $$
declare p public.profiles;
begin
  if auth.uid() is null then raise exception 'Please sign in first.'; end if;
  select * into p from public.profiles where id = auth.uid();
  if p.id is null then raise exception 'You have not joined the group yet.'; end if;
  if not p.active then raise exception 'Your membership is paused. Talk to the Executive.'; end if;
  return p;
end $$;

create or replace function public.is_member() returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.profiles where id = auth.uid() and active)
$$;

create or replace function public.week_complete(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (select 1 from public.goals g where g.user_id = p_user and g.week_start = p_week)
     and not exists (
       select 1 from public.goals g
       where g.user_id = p_user and g.week_start = p_week
         and (select count(*) from public.logs l where l.goal_id = g.id) < g.target)
$$;

-- How many days of a week (Monday to Sunday) a member's approved leave covers.
create or replace function public.leave_days(p_user uuid, p_week date) returns int
language sql stable security definer set search_path = public as $$
  select coalesce(sum(greatest(0, (least(l.approved_until, p_week + 6) - greatest(l.start_date, p_week)) + 1)), 0)::int
  from public.leave_requests l
  where l.user_id = p_user and l.start_date <= p_week + 6 and l.approved_until >= p_week
$$;

-- A member is "on leave" for a week when leave covers enough of it (the leave_min_days setting).
create or replace function public.on_leave(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select public.leave_days(p_user, p_week) >= (select leave_min_days from public.settings where id = 1)
$$;

-- Eligible Members for a given week: active, marked eligible, and not on leave that week.
create or replace function public.eligible_count(p_week date) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from public.profiles p
  where p.active and p.eligible and not public.on_leave(p.id, p_week)
$$;

-- Weeks in a row with every goal met. The current week counts once it is complete.
-- Excused weeks and leave weeks neither add to the streak nor break it.
create or replace function public.streak(p_user uuid) returns int
language plpgsql stable security definer set search_path = public as $$
declare
  v_tz text; w date; n int := 0; i int := 0;
begin
  select timezone into v_tz from public.profiles where id = p_user;
  if v_tz is null then return 0; end if;
  w := public.week_of(v_tz);
  if public.week_complete(p_user, w) then n := 1; end if;
  loop
    w := w - 7; i := i + 1;
    exit when i > 520;
    if exists (select 1 from public.week_rulings r where r.user_id = p_user and r.week_start = w)
       or public.on_leave(p_user, w) then
      continue;
    end if;
    exit when not public.week_complete(p_user, w);
    n := n + 1;
  end loop;
  return n;
end $$;

-- Until when a member may change their goals for a week, or null if they may not.
--   * next week: until its own Monday lock
--   * this week: until the Monday lock; or, if they joined after that lock and the
--     first-week setting is on, for 24 hours after joining
create or replace function public.edit_until(p_user uuid, p_week date) returns timestamptz
language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles; v_cur date; v_lock timestamptz; v_grace timestamptz;
begin
  select * into p from public.profiles where id = p_user;
  if p.id is null or p_week is null then return null; end if;
  v_cur := public.week_of(p.timezone);
  v_lock := public.lock_at(p_week, p.timezone);
  if p_week = v_cur + 7 then return v_lock; end if;
  if p_week <> v_cur then return null; end if;
  if public.app_now() < v_lock then return v_lock; end if;
  if (select first_week_grace from public.settings where id = 1) and p.joined_at >= v_lock then
    v_grace := p.joined_at + interval '24 hours';
    if public.app_now() < v_grace then return v_grace; end if;
  end if;
  return null;
end $$;

-- Goals carry over: when a member's week starts with nothing declared, last week's
-- goals (the most recent week with any, up to 8 weeks back) are copied in. The
-- member can still change them until the Monday lock. Runs whenever the app asks
-- for the state of the week, so whoever opens the app first each week sets it up.
create or replace function public.roll_goals() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('accountability-bros roll_goals'));
  insert into public.goals (user_id, week_start, activity, category, target, position, created_at, carried)
  select p.id, w.wk, g.activity, g.category, g.target, g.position, public.app_now(), true
  from public.profiles p
  cross join lateral (select public.week_of(p.timezone) as wk) w
  cross join lateral (
    select max(g2.week_start) as src from public.goals g2
    where g2.user_id = p.id and g2.week_start < w.wk and g2.week_start >= w.wk - 56) src
  join public.goals g on g.user_id = p.id and g.week_start = src.src
  where p.active
    and not exists (select 1 from public.goals g3 where g3.user_id = p.id and g3.week_start = w.wk);
end $$;

-- ------------------------------------------------------- joining & state ---

create or replace function public.get_state() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  p public.profiles; s public.settings;
  v_week date; v_lock timestamptz; v_until timestamptz; v_now timestamptz := public.app_now();
begin
  if v_uid is null then raise exception 'Please sign in first.'; end if;
  select * into p from public.profiles where id = v_uid;
  if p.id is null then
    return jsonb_build_object('member', false, 'first', not exists (select 1 from public.profiles));
  end if;
  if not p.active then
    return jsonb_build_object('member', false, 'paused', true);
  end if;
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  v_week := public.week_of(p.timezone);
  v_lock := public.lock_at(v_week, p.timezone);
  v_until := public.edit_until(p.id, v_week);
  return jsonb_build_object(
    'member', true,
    'me', jsonb_build_object('id', p.id, 'nickname', p.nickname, 'title', p.title, 'timezone', p.timezone,
      'avatar_path', p.avatar_path,
      'eligible', p.eligible, 'is_admin', p.is_admin, 'can_manage_kitty', p.can_manage_kitty,
      'is_ombudsman', p.is_ombudsman, 'is_attorney', p.is_attorney),
    'settings', jsonb_build_object('group_name', s.group_name, 'min_goals', s.min_goals,
      'min_physical_minutes', s.min_physical_minutes, 'forfeit_per_member', s.forfeit_per_member,
      'forfeit_due_days', s.forfeit_due_days, 'dispute_fee', s.dispute_fee, 'dispute_days', s.dispute_days),
    'now', v_now, 'week_start', v_week, 'lock_at', v_lock,
    -- "locked" means this member can no longer change this week's goals.
    'locked', v_until is null, 'edit_until', v_until, 'grace', v_until is not null and v_now >= v_lock);
end $$;

-- The very first person to join needs no code and becomes the admin.
-- Everyone after that needs the join code.
create or replace function public.join_group(p_code text, p_nickname text, p_timezone text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  v_uid uuid := auth.uid();
  v_first boolean; v_code text;
  v_nick text := btrim(coalesce(p_nickname, ''));
begin
  if v_uid is null then raise exception 'Please sign in first.'; end if;
  if exists (select 1 from public.profiles where id = v_uid) then return public.get_state(); end if;
  if length(v_nick) < 1 or length(v_nick) > 20 then
    raise exception 'Pick a name between 1 and 20 characters.';
  end if;
  select join_code into v_code from public.settings where id = 1 for update;
  v_first := not exists (select 1 from public.profiles);
  if not v_first and upper(btrim(coalesce(p_code, ''))) <> upper(v_code) then
    raise exception 'That join code is not right.';
  end if;
  if exists (select 1 from public.profiles where lower(nickname) = lower(v_nick)) then
    raise exception 'Someone already has that name.';
  end if;
  insert into public.profiles (id, nickname, timezone, is_admin, can_manage_kitty, joined_at)
  values (v_uid, v_nick, public.safe_tz(p_timezone), v_first, v_first, public.app_now());
  return public.get_state();
end $$;

create or replace function public.update_my_profile(p_nickname text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_nick text := btrim(coalesce(p_nickname, ''));
begin
  if length(v_nick) < 1 or length(v_nick) > 20 then
    raise exception 'Pick a name between 1 and 20 characters.';
  end if;
  if exists (select 1 from public.profiles where lower(nickname) = lower(v_nick) and id <> m.id) then
    raise exception 'Someone already has that name.';
  end if;
  update public.profiles set nickname = v_nick where id = m.id;
  return public.get_state();
end $$;

-- ----------------------------------------------------------------- goals ---

create or replace function public.get_week(p_week date default null, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles;
  v_week date; v_cur date; v_lock timestamptz; v_goals jsonb; v_hist jsonb; v_reason text;
begin
  if p_user is null or p_user = m.id then
    t := m;
  else
    select * into t from public.profiles where id = p_user;
    if t.id is null then raise exception 'Member not found.'; end if;
  end if;
  perform public.roll_goals();
  v_cur := public.week_of(t.timezone);
  v_week := coalesce(p_week, v_cur);
  v_lock := public.lock_at(v_week, t.timezone);

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', g.id, 'activity', g.activity, 'category', g.category, 'target', g.target,
           'done', (select count(*) from public.logs l where l.goal_id = g.id))
           order by g.position, g.created_at), '[]'::jsonb)
    into v_goals
    from public.goals g where g.user_id = t.id and g.week_start = v_week;

  select reason into v_reason from public.week_notes where user_id = t.id and week_start = v_week;

  select coalesce(jsonb_agg(jsonb_build_object(
           'week_start', w.d,
           'declared', (select coalesce(sum(g.target), 0) from public.goals g where g.user_id = t.id and g.week_start = w.d),
           'done', (select count(*) from public.logs l where l.user_id = t.id and l.week_start = w.d and not l.extra))
           order by w.d), '[]'::jsonb)
    into v_hist
    from (select (v_week - 7 * i) as d from generate_series(1, 4) as i) w;

  return jsonb_build_object(
    'user_id', t.id, 'nickname', t.nickname, 'title', t.title, 'timezone', t.timezone, 'avatar_path', t.avatar_path,
    'week_start', v_week, 'current_week', v_cur, 'lock_at', v_lock,
    'editable', public.edit_until(t.id, v_week) is not null, 'edit_until', public.edit_until(t.id, v_week),
    'goals', v_goals, 'reason', v_reason, 'history', v_hist,
    'leave_days', public.leave_days(t.id, v_week), 'on_leave', public.on_leave(t.id, v_week),
    'carried', exists (select 1 from public.goals g where g.user_id = t.id and g.week_start = v_week and g.carried));
end $$;

-- Replace a member's goals for a week. Members can do this for the current week
-- until the Monday lock (or for 24 hours after joining mid-week), and for next week at any time. The Executive (admins)
-- can change another member's goals after the lock, for agreed substitutions.
create or replace function public.save_goals(p_week date, p_goals jsonb, p_reason text default null, p_user uuid default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles; s public.settings;
  v_cur date; v_item jsonb; v_id uuid; v_activity text; v_category text; v_target int; v_done int;
  v_total int := 0; v_pos int := 0; v_keep uuid[] := '{}';
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_override boolean := false; r record;
begin
  if p_user is not null and p_user <> m.id then
    if not m.is_admin then raise exception 'Only the Executive can change another member''s goals.'; end if;
    select * into t from public.profiles where id = p_user;
    if t.id is null then raise exception 'Member not found.'; end if;
    v_override := true;
  else
    t := m;
  end if;
  select * into s from public.settings where id = 1;

  if p_week is null or extract(isodow from p_week) <> 1 then raise exception 'Weeks start on a Monday.'; end if;
  v_cur := public.week_of(t.timezone);
  if not v_override then
    if p_week <> v_cur and p_week <> v_cur + 7 then
      raise exception 'You can only set goals for this week or next week.';
    end if;
    if public.edit_until(t.id, p_week) is null then
      raise exception 'This week''s goals locked on Monday at 11:59 pm.';
    end if;
  end if;

  if p_goals is null or jsonb_typeof(p_goals) <> 'array' then raise exception 'Goals are missing.'; end if;
  if jsonb_array_length(p_goals) > 12 then raise exception 'That is too many separate goals (12 at most).'; end if;

  for v_item in select * from jsonb_array_elements(p_goals) loop
    v_activity := btrim(coalesce(v_item->>'activity', ''));
    v_category := coalesce(v_item->>'category', 'physical');
    v_target := coalesce((v_item->>'target')::int, 0);
    v_id := nullif(v_item->>'id', '')::uuid;
    if length(v_activity) < 1 or length(v_activity) > 40 then
      raise exception 'Give each goal a name (up to 40 characters).';
    end if;
    if v_category not in ('physical', 'lifestyle', 'recovery') then raise exception 'Unknown goal type.'; end if;
    if v_target < 1 or v_target > 14 then raise exception 'Each goal needs a count between 1 and 14.'; end if;
    v_total := v_total + v_target;
    if v_id is not null then
      update public.goals set activity = v_activity, category = v_category, target = v_target, position = v_pos, carried = false
        where id = v_id and user_id = t.id and week_start = p_week;
      if not found then raise exception 'One of those goals no longer exists. Reload and try again.'; end if;
      select count(*) into v_done from public.logs where goal_id = v_id;
      if v_done > v_target then
        raise exception '"%" already has % logged, so it cannot go below that.', v_activity, v_done;
      end if;
    else
      insert into public.goals (user_id, week_start, activity, category, target, position, created_at)
        values (t.id, p_week, v_activity, v_category, v_target, v_pos, public.app_now())
        returning id into v_id;
    end if;
    v_keep := v_keep || v_id;
    v_pos := v_pos + 1;
  end loop;

  if v_total < s.min_goals and v_reason is null and not v_override and not public.on_leave(t.id, p_week) then
    raise exception 'That is under the minimum of %. Add a reason for the lighter week.', s.min_goals;
  end if;

  for r in
    select g.id, g.activity, (select count(*) from public.logs l where l.goal_id = g.id) as done
    from public.goals g
    where g.user_id = t.id and g.week_start = p_week and not (g.id = any (v_keep))
  loop
    if r.done > 0 then
      raise exception '"%" already has activity logged, so it cannot be removed.', r.activity;
    end if;
    delete from public.goals where id = r.id;
  end loop;

  if v_reason is null then
    delete from public.week_notes where user_id = t.id and week_start = p_week;
  else
    insert into public.week_notes (user_id, week_start, reason) values (t.id, p_week, v_reason)
      on conflict (user_id, week_start) do update set reason = excluded.reason;
  end if;

  return public.get_week(p_week, t.id);
end $$;

-- --------------------------------------------------------------- logging ---

-- Rank details sent back after logging: the stamp style, points, whether this session
-- completed the week (worth a point), and whether that moved the member up a rank.
create or replace function public.log_rank(p_user uuid, p_completed boolean) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare r jsonb := public.rank_state(p_user); v_points int := (r->>'points')::int;
begin
  return jsonb_build_object('style', public.stamp_style(p_user), 'rank_points', v_points,
    'week_completed', p_completed,
    'ranked_up', p_completed and public.rank_index(v_points) > public.rank_index(v_points - 1));
end $$;

-- Record one completed activity. The time is the server's, the week is worked
-- out from that time, and the entry cannot be edited afterwards.
drop function if exists public.log_activity(uuid, int, text);
create or replace function public.log_activity(p_goal_id uuid, p_duration int, p_photo_path text, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; g public.goals; v_log public.logs;
  v_cur date; v_done int; v_day date; v_short boolean; v_same boolean;
  v_week_done int; v_week_total int; v_was_complete boolean;
begin
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  select * into g from public.goals where id = p_goal_id and user_id = m.id for update;
  if g.id is null then raise exception 'That goal was not found.'; end if;
  v_cur := public.week_of(m.timezone);
  if g.week_start <> v_cur then raise exception 'That goal is not from this week.'; end if;
  select count(*) into v_done from public.logs where goal_id = g.id;
  if v_done >= g.target then
    raise exception 'You have already done all % of "%" this week.', g.target, g.activity;
  end if;
  if p_duration is null or p_duration < 1 or p_duration > 1440 then
    raise exception 'Enter how many minutes it took.';
  end if;
  if p_photo_path is null or p_photo_path not like (m.id::text || '/%') then
    raise exception 'A proof photo is required.';
  end if;
  if exists (select 1 from public.logs where photo_path = p_photo_path) then
    raise exception 'That photo has already been used.';
  end if;

  v_day := (public.app_now() at time zone m.timezone)::date;
  v_was_complete := public.week_complete(m.id, v_cur);
  v_short := g.category = 'physical' and p_duration <= s.min_physical_minutes;
  v_same := exists (select 1 from public.logs where goal_id = g.id and local_day = v_day);

  insert into public.logs (user_id, goal_id, week_start, local_day, duration_min, photo_path, flag_short, flag_same_day, logged_at, note)
    values (m.id, g.id, v_cur, v_day, p_duration, p_photo_path, v_short, v_same, public.app_now(), left(btrim(coalesce(p_note, '')), 500))
    returning * into v_log;

  select coalesce(sum(target), 0) into v_week_total from public.goals where user_id = m.id and week_start = v_cur;
  select count(*) into v_week_done from public.logs where user_id = m.id and week_start = v_cur and not extra;

  return jsonb_build_object(
    'id', v_log.id, 'logged_at', v_log.logged_at, 'duration_min', v_log.duration_min,
    'flag_short', v_short, 'flag_same_day', v_same, 'extra', false, 'avatar_path', m.avatar_path,
    'activity', g.activity, 'category', g.category, 'nickname', m.nickname, 'timezone', m.timezone,
    'done', v_week_done, 'total', v_week_total, 'goal_done', v_done + 1, 'goal_target', g.target,
    'group_name', s.group_name, 'min_physical_minutes', s.min_physical_minutes)
    || public.log_rank(m.id, public.week_complete(m.id, v_cur) and not v_was_complete);
end $$;

-- Record an extra session: something done this week that is not one of the member's
-- goals. Same proof rules as any session. It never changes the weekly tally.
create or replace function public.log_extra(p_activity text, p_category text, p_duration int, p_photo_path text, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_log public.logs;
  v_activity text := btrim(coalesce(p_activity, ''));
  v_category text := coalesce(p_category, 'physical');
  v_cur date; v_day date; v_week_done int; v_week_total int;
begin
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  if length(v_activity) < 1 or length(v_activity) > 40 then
    raise exception 'Say what you did (up to 40 characters).';
  end if;
  if v_category not in ('physical', 'lifestyle', 'recovery') then raise exception 'Unknown activity type.'; end if;
  if p_duration is null or p_duration < 1 or p_duration > 1440 then
    raise exception 'Enter how many minutes it took.';
  end if;
  if p_photo_path is null or p_photo_path not like (m.id::text || '/%') then
    raise exception 'A proof photo is required.';
  end if;
  if exists (select 1 from public.logs where photo_path = p_photo_path) then
    raise exception 'That photo has already been used.';
  end if;
  v_cur := public.week_of(m.timezone);
  v_day := (public.app_now() at time zone m.timezone)::date;
  insert into public.logs (user_id, goal_id, extra, activity, category, week_start, local_day, duration_min, photo_path,
                           flag_short, flag_same_day, logged_at, note)
    values (m.id, null, true, v_activity, v_category, v_cur, v_day, p_duration, p_photo_path,
            false, false, public.app_now(), left(btrim(coalesce(p_note, '')), 500))
    returning * into v_log;
  select coalesce(sum(target), 0) into v_week_total from public.goals where user_id = m.id and week_start = v_cur;
  select count(*) into v_week_done from public.logs where user_id = m.id and week_start = v_cur and not extra;
  return jsonb_build_object(
    'id', v_log.id, 'logged_at', v_log.logged_at, 'duration_min', v_log.duration_min,
    'flag_short', false, 'flag_same_day', false, 'extra', true, 'avatar_path', m.avatar_path,
    'activity', v_activity, 'category', v_category, 'nickname', m.nickname, 'timezone', m.timezone,
    'done', v_week_done, 'total', v_week_total,
    'group_name', s.group_name, 'min_physical_minutes', s.min_physical_minutes)
    || public.log_rank(m.id, false);
end $$;

-- Profile picture: a photo the member uploaded to their own folder, or null to remove it.
create or replace function public.set_avatar(p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  if v_path is not null then
    if v_path not like (m.id::text || '/%') then raise exception 'That photo is not yours.'; end if;
    if not exists (select 1 from storage.objects where bucket_id = 'proof' and name = v_path) then
      raise exception 'That photo did not upload. Try again.';
    end if;
  end if;
  update public.profiles set avatar_path = v_path where id = m.id;
  return public.get_state();
end $$;

-- The Executive can set (or remove) another member's profile picture. The photo is
-- uploaded to the admin's own folder, since nobody can upload into someone else's.
create or replace function public.set_member_avatar(p_user uuid, p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Member not found.'; end if;
  if v_path is not null then
    if v_path not like (m.id::text || '/%') and v_path not like (p_user::text || '/%') then
      raise exception 'That photo is not one you uploaded.';
    end if;
    if not exists (select 1 from storage.objects where bucket_id = 'proof' and name = v_path) then
      raise exception 'That photo did not upload. Try again.';
    end if;
  end if;
  update public.profiles set avatar_path = v_path where id = p_user;
  return public.list_members();
end $$;

-- A member can undo their own entry for 15 minutes (wrong goal, wrong photo).
-- After that only the Executive can remove it, and never their own.
create or replace function public.undo_log(p_log_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.logs;
begin
  select * into l from public.logs where id = p_log_id;
  if l.id is null then raise exception 'That entry was not found.'; end if;
  if l.user_id = m.id then
    if public.app_now() > l.logged_at + interval '15 minutes' then
      raise exception 'Entries can only be undone within 15 minutes. Ask the Executive.';
    end if;
  elsif not m.is_admin then
    raise exception 'Only the Executive can remove another member''s entry.';
  end if;
  delete from public.logs where id = l.id;
  return jsonb_build_object('ok', true);
end $$;

-- ----------------------------------------------------------------- group ---

create or replace function public.get_group() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v jsonb;
begin
  perform public.roll_goals();
  select coalesce(jsonb_agg(x.j order by x.so nulls last, x.ja), '[]'::jsonb) into v
  from (
    select p.sort_order as so, p.joined_at as ja,
      jsonb_build_object(
        'id', p.id, 'nickname', p.nickname, 'title', p.title, 'eligible', p.eligible, 'is_me', p.id = m.id,
        'avatar_path', p.avatar_path, 'week_start', w.wk, 'rank', (public.rank_state(p.id)->>'rank')::int,
        'total', (select coalesce(sum(g.target), 0) from public.goals g where g.user_id = p.id and g.week_start = w.wk),
        'done', (select count(*) from public.logs l where l.user_id = p.id and l.week_start = w.wk and not l.extra),
        'extras', (select count(*) from public.logs l where l.user_id = p.id and l.week_start = w.wk and l.extra),
        'flags', (select count(*) from public.logs l where l.user_id = p.id and l.week_start = w.wk and (l.flag_short or l.flag_same_day)),
        'reason', (select n.reason from public.week_notes n where n.user_id = p.id and n.week_start = w.wk),
        'on_leave', public.on_leave(p.id, w.wk),
        'streak', public.streak(p.id)) as j
    from public.profiles p
    cross join lateral (select public.week_of(p.timezone) as wk) w
    where p.active
  ) x;
  return jsonb_build_object('week_start', public.week_of(m.timezone), 'members', v);
end $$;

create or replace function public.get_member(p_user uuid, p_week date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_base jsonb; v_week date; v_logs jsonb; v_user uuid;
begin
  v_base := public.get_week(p_week, p_user);
  v_week := (v_base->>'week_start')::date;
  v_user := (v_base->>'user_id')::uuid;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'activity', coalesce(g.activity, l.activity), 'category', coalesce(g.category, l.category),
           'extra', l.extra, 'duration_min', l.duration_min,
           'logged_at', l.logged_at, 'photo_path', l.photo_path,
           'flag_short', l.flag_short, 'flag_same_day', l.flag_same_day,
           'note', case when l.user_id = m.id then l.note else '' end,
           'can_undo', (l.user_id = m.id and public.app_now() <= l.logged_at + interval '15 minutes')
                       or (m.is_admin and l.user_id <> m.id))
           order by l.logged_at), '[]'::jsonb)
    into v_logs
    from public.logs l left join public.goals g on g.id = l.goal_id
    where l.user_id = v_user and l.week_start = v_week;
  return v_base || jsonb_build_object(
    'logs', v_logs,
    'rank', (public.rank_state(v_user)->>'rank')::int,
    'swaps', (select coalesce(jsonb_agg(public.swap_json(w, m.id) order by w.created_at), '[]'::jsonb)
              from public.goal_swaps w where w.user_id = v_user and w.week_start = v_week and w.status <> 'declined'),
    'badges', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(public.badges_of(v_user)) x where (x->>'earned')::boolean),
    'style', case when v_user = m.id then public.stamp_style(v_user) end,
    'streak', public.streak(v_user),
    'is_me', v_user = m.id,
    'excused', exists (select 1 from public.week_rulings r where r.user_id = v_user and r.week_start = v_week));
end $$;

-- ----------------------------------------------------------------- kitty ---

create or replace function public.get_kitty() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
  v_elig int; v_in numeric; v_owed numeric;
  v_entries jsonb; v_misses jsonb := '[]'::jsonb; v_members jsonb := '[]'::jsonb;
begin
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  v_elig := public.eligible_count(public.week_of(m.timezone));
  select coalesce(sum(amount) filter (where status = 'paid'), 0),
         coalesce(sum(amount) filter (where status = 'owed'), 0)
    into v_in, v_owed from public.ledger;

  select coalesce(jsonb_agg(jsonb_build_object(
           'id', e.id, 'user_id', e.user_id, 'nickname', p.nickname, 'kind', e.kind, 'week_start', e.week_start,
           'amount', e.amount, 'note', e.note, 'status', e.status, 'due_date', e.due_date,
           'paid_at', e.paid_at, 'created_at', e.created_at, 'is_mine', e.user_id = m.id,
           'dispute_id', (select d.id from public.disputes d where (d.ledger_id = e.id or d.fee_entry = e.id)
                            and d.status not in ('draft', 'advice') order by d.created_at desc limit 1))
           order by (e.status = 'owed') desc, e.created_at desc), '[]'::jsonb)
    into v_entries
    from public.ledger e join public.profiles p on p.id = e.user_id;

  if m.can_manage_kitty then
    -- Finished weeks (up to four back) where an eligible member fell short and
    -- nothing has been decided yet.
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', q.id, 'nickname', q.nickname, 'week_start', q.wk, 'total', q.total, 'done', q.done, 'is_mine', q.id = m.id,
             'amount', s.forfeit_per_member * greatest(public.eligible_count(q.wk), 1))
             order by q.wk desc, q.nickname), '[]'::jsonb)
      into v_misses
      from (
        select p.id, p.nickname, w.wk,
          (select coalesce(sum(g.target), 0) from public.goals g where g.user_id = p.id and g.week_start = w.wk) as total,
          (select count(*) from public.logs l where l.user_id = p.id and l.week_start = w.wk and not l.extra) as done
        from public.profiles p
        cross join generate_series(1, 4) as i
        cross join lateral (select public.week_of(p.timezone) - 7 * i as wk) w
        where p.active and p.eligible
          and p.joined_at < public.lock_at(w.wk, p.timezone)
          and not public.week_complete(p.id, w.wk)
          and not exists (select 1 from public.ledger e where e.user_id = p.id and e.kind = 'forfeit' and e.week_start = w.wk)
          and not exists (select 1 from public.week_rulings r where r.user_id = p.id and r.week_start = w.wk)
          and not public.on_leave(p.id, w.wk)
      ) q;
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', p.nickname) order by p.nickname), '[]'::jsonb)
      into v_members from public.profiles p where p.active;
  end if;

  return jsonb_build_object(
    'in_kitty', v_in, 'owed', v_owed, 'eligible_count', v_elig,
    'forfeit_per_member', s.forfeit_per_member, 'forfeit_amount', s.forfeit_per_member * v_elig,
    'forfeit_due_days', s.forfeit_due_days,
    'can_manage', m.can_manage_kitty, 'entries', v_entries, 'misses', v_misses, 'members', v_members);
end $$;

create or replace function public.issue_forfeit(p_user uuid, p_week date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles; s public.settings; v_elig int;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  select * into t from public.profiles where id = p_user;
  if t.id is null then raise exception 'Member not found.'; end if;
  if p_week is null or extract(isodow from p_week) <> 1 then raise exception 'Weeks start on a Monday.'; end if;
  if p_week >= public.week_of(t.timezone) then raise exception 'That week has not finished yet.'; end if;
  if exists (select 1 from public.ledger where user_id = p_user and kind = 'forfeit' and week_start = p_week) then
    raise exception 'A forfeit for that week already exists.';
  end if;
  if public.on_leave(p_user, p_week) then raise exception '% was on leave that week.', t.nickname; end if;
  select * into s from public.settings where id = 1;
  -- $5 x the number of Eligible Members for that week (members on leave do not count).
  v_elig := public.eligible_count(p_week);
  insert into public.ledger (user_id, kind, week_start, amount, status, due_date, created_by, created_at)
  values (p_user, 'forfeit', p_week, s.forfeit_per_member * greatest(v_elig, 1), 'owed',
          (public.app_now() at time zone m.timezone)::date + s.forfeit_due_days, m.id, public.app_now());
  return public.get_kitty();
end $$;

create or replace function public.excuse_week(p_user uuid, p_week date, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  if p_user = m.id then raise exception 'Another Kitty manager has to excuse your own week.'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Member not found.'; end if;
  insert into public.week_rulings (user_id, week_start, note, decided_by, decided_at)
  values (p_user, p_week, btrim(coalesce(p_note, '')), m.id, public.app_now())
  on conflict (user_id, week_start) do update set note = excluded.note, decided_by = excluded.decided_by, decided_at = excluded.decided_at;
  return public.get_kitty();
end $$;

create or replace function public.add_entry(p_user uuid, p_kind text, p_amount numeric, p_note text default '', p_week date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Member not found.'; end if;
  if p_kind not in ('forfeit', 'fee', 'other') then raise exception 'Unknown entry type.'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 10000 then raise exception 'Enter an amount above zero.'; end if;
  if p_kind = 'forfeit' and p_week is null then raise exception 'Pick the week the forfeit is for.'; end if;
  if p_kind = 'forfeit' and exists (select 1 from public.ledger where user_id = p_user and kind = 'forfeit' and week_start = p_week) then
    raise exception 'A forfeit for that week already exists.';
  end if;
  select * into s from public.settings where id = 1;
  insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_by, created_at)
  values (p_user, p_kind, p_week, round(p_amount, 2), left(btrim(coalesce(p_note, '')), 140), 'owed',
          (public.app_now() at time zone m.timezone)::date + s.forfeit_due_days, m.id, public.app_now());
  return public.get_kitty();
end $$;

-- No manager can mark their own entry as paid, or delete it.
create or replace function public.set_paid(p_id uuid, p_paid boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  e public.ledger;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  select * into e from public.ledger where id = p_id;
  if e.id is null then raise exception 'That entry was not found.'; end if;
  if e.user_id = m.id then raise exception 'Another Kitty manager has to mark your own entry.'; end if;
  if e.status = 'waived' then raise exception 'That entry was waived after a dispute.'; end if;
  if p_paid then
    update public.ledger set status = 'paid', paid_at = public.app_now(), paid_marked_by = m.id where id = p_id;
  else
    update public.ledger set status = 'owed', paid_at = null, paid_marked_by = null where id = p_id;
  end if;
  return public.get_kitty();
end $$;

create or replace function public.delete_entry(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  e public.ledger;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  select * into e from public.ledger where id = p_id;
  if e.id is null then raise exception 'That entry was not found.'; end if;
  if e.user_id = m.id then raise exception 'Another Kitty manager has to remove your own entry.'; end if;
  delete from public.ledger where id = p_id;
  return public.get_kitty();
end $$;

-- ----------------------------------------------------------------- leave ---

create or replace function public.get_leave() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_today date; v_week date; v_mine jsonb; v_pending jsonb := '[]'::jsonb; v_all jsonb := '[]'::jsonb;
begin
  select * into s from public.settings where id = 1;
  v_today := (public.app_now() at time zone m.timezone)::date;
  v_week := public.week_of(m.timezone);
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', l.id, 'kind', l.kind, 'start_date', l.start_date, 'end_date', l.end_date,
           'approved_until', l.approved_until, 'status', l.status, 'note', l.note,
           'state', case when l.end_date < v_today then 'past' when l.start_date > v_today then 'upcoming' else 'current' end)
           order by l.start_date desc), '[]'::jsonb)
    into v_mine
    from (select * from public.leave_requests where user_id = m.id order by start_date desc limit 20) l;
  if m.is_admin then
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', l.id, 'user_id', l.user_id, 'nickname', p.nickname, 'kind', l.kind,
             'start_date', l.start_date, 'end_date', l.end_date, 'approved_until', l.approved_until,
             'note', l.note, 'is_mine', l.user_id = m.id) order by l.created_at), '[]'::jsonb)
      into v_pending
      from public.leave_requests l join public.profiles p on p.id = l.user_id
      where l.status = 'pending';
    -- Everyone's leave that is current, upcoming, or finished in the last 4 weeks.
    select coalesce(jsonb_agg(jsonb_build_object(
             'id', l.id, 'user_id', l.user_id, 'nickname', p.nickname, 'kind', l.kind,
             'start_date', l.start_date, 'end_date', l.end_date, 'approved_until', l.approved_until,
             'status', l.status, 'note', l.note,
             'state', case when l.end_date < v_today then 'past' when l.start_date > v_today then 'upcoming' else 'current' end)
             order by l.start_date desc, p.nickname), '[]'::jsonb)
      into v_all
      from public.leave_requests l join public.profiles p on p.id = l.user_id
      where l.end_date >= v_today - 28;
  end if;
  return jsonb_build_object(
    'today', v_today, 'week_start', v_week, 'min_days', s.leave_min_days, 'is_admin', m.is_admin,
    'this_week', jsonb_build_object('days', public.leave_days(m.id, v_week), 'on_leave', public.on_leave(m.id, v_week)),
    'next_week', jsonb_build_object('days', public.leave_days(m.id, v_week + 7), 'on_leave', public.on_leave(m.id, v_week + 7)),
    'leaves', v_mine, 'pending', v_pending, 'all', v_all);
end $$;

-- Clause 9: annual leave is requested before it begins and cannot be refused.
-- Sick leave can start today or later (never backdated). Up to 7 days is
-- automatic; beyond that the first 7 days stand and the Executive decides the rest.
create or replace function public.request_leave(p_kind text, p_start date, p_end date, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_today date; v_long boolean;
begin
  v_today := (public.app_now() at time zone m.timezone)::date;
  if p_kind is null or p_kind not in ('annual', 'sick') then raise exception 'Choose annual leave or sick leave.'; end if;
  if p_start is null or p_end is null then raise exception 'Pick the first and last day.'; end if;
  if p_end < p_start then raise exception 'The last day is before the first day.'; end if;
  if p_end - p_start > 365 then raise exception 'That is more than a year. Check the dates.'; end if;
  if p_kind = 'annual' and p_start <= v_today then
    raise exception 'Annual leave has to be requested before it starts, so the first day must be tomorrow or later.';
  end if;
  if p_kind = 'sick' and p_start < v_today then
    raise exception 'Sick leave cannot be backdated. It can start today or later.';
  end if;
  if exists (select 1 from public.leave_requests where user_id = m.id and start_date <= p_end and end_date >= p_start) then
    raise exception 'You already have leave over those dates.';
  end if;
  v_long := p_kind = 'sick' and (p_end - p_start + 1) > 7;
  insert into public.leave_requests (user_id, kind, start_date, end_date, approved_until, status, note, created_at)
  values (m.id, p_kind, p_start, p_end,
          case when v_long then p_start + 6 else p_end end,
          case when v_long then 'pending' else 'approved' end,
          left(btrim(coalesce(p_note, '')), 280), public.app_now());
  return public.get_leave();
end $$;

-- Cancel leave that has not started, or end current leave today. Past leave stays on the record.
create or replace function public.cancel_leave(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.leave_requests; v_today date;
begin
  v_today := (public.app_now() at time zone m.timezone)::date;
  select * into l from public.leave_requests where id = p_id and user_id = m.id;
  if l.id is null then raise exception 'That leave was not found.'; end if;
  if l.end_date < v_today then raise exception 'That leave has already finished.'; end if;
  if l.start_date > v_today then
    delete from public.leave_requests where id = l.id;
  else
    update public.leave_requests
      set end_date = v_today,
          approved_until = least(approved_until, v_today),
          status = case when status = 'pending' and v_today <= start_date + 6 then 'approved' else status end
      where id = l.id;
  end if;
  return public.get_leave();
end $$;

-- The Executive approves or declines the part of a sick leave beyond its first 7 days.
create or replace function public.decide_leave(p_id uuid, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.leave_requests;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select * into l from public.leave_requests where id = p_id;
  if l.id is null then raise exception 'That leave was not found.'; end if;
  if l.user_id = m.id then raise exception 'The other member of the Executive has to decide your own leave.'; end if;
  if l.status <> 'pending' then raise exception 'That leave has already been decided.'; end if;
  update public.leave_requests
    set status = case when p_approve then 'approved' else 'declined' end,
        approved_until = case when p_approve then end_date else approved_until end,
        decided_by = m.id, decided_at = public.app_now()
    where id = l.id;
  return public.get_leave();
end $$;

-- ------------------------------------------------------------------ feed ---

create or replace function public.reactions_json(p_log uuid, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'mine', (select r.kind from public.log_reactions r where r.log_id = p_log and r.user_id = p_viewer),
    'love', (select coalesce(jsonb_agg(p.nickname order by r.created_at, p.nickname), '[]'::jsonb)
             from public.log_reactions r join public.profiles p on p.id = r.user_id where r.log_id = p_log and r.kind = 'love'),
    'hmm',  (select coalesce(jsonb_agg(p.nickname order by r.created_at), '[]'::jsonb)
             from public.log_reactions r join public.profiles p on p.id = r.user_id where r.log_id = p_log and r.kind = 'hmm'))
$$;

-- Everyone's activities, newest first. Private notes are never included.
create or replace function public.get_feed(p_before timestamptz default null, p_limit int default 20) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_limit int := least(greatest(coalesce(p_limit, 20), 1), 50);
  v jsonb; v_last timestamptz;
begin
  select coalesce(jsonb_agg(x.j order by x.logged_at desc, x.id), '[]'::jsonb) into v
  from (
    select l.logged_at, l.id, jsonb_build_object(
      'id', l.id, 'user_id', l.user_id, 'nickname', p.nickname, 'title', p.title, 'is_me', l.user_id = m.id,
      'avatar_path', p.avatar_path, 'extra', l.extra, 'rank', (public.rank_state(l.user_id)->>'rank')::int,
      'activity', coalesce(g.activity, l.activity), 'category', coalesce(g.category, l.category), 'duration_min', l.duration_min,
      'logged_at', l.logged_at, 'photo_path', l.photo_path,
      'flag_short', l.flag_short, 'flag_same_day', l.flag_same_day,
      'done', (select count(*) from public.logs l2 where l2.user_id = l.user_id and l2.week_start = l.week_start
                 and l2.logged_at <= l.logged_at and not l2.extra),
      'total', (select coalesce(sum(g2.target), 0) from public.goals g2 where g2.user_id = l.user_id and g2.week_start = l.week_start),
      'reactions', public.reactions_json(l.id, m.id)) as j
    from public.logs l
    left join public.goals g on g.id = l.goal_id
    join public.profiles p on p.id = l.user_id
    where p.active and (p_before is null or l.logged_at < p_before)
    order by l.logged_at desc, l.id
    limit v_limit
  ) x;
  v_last := (v->-1->>'logged_at')::timestamptz;
  return jsonb_build_object('items', v,
    'more', v_last is not null and exists (
      select 1 from public.logs l join public.profiles p on p.id = l.user_id where p.active and l.logged_at < v_last));
end $$;

-- React to someone else's activity. One reaction each: sending another kind
-- switches it, and sending nothing removes it.
create or replace function public.react_to_log(p_log_id uuid, p_kind text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.logs; v_kind text := nullif(btrim(coalesce(p_kind, '')), '');
begin
  select * into l from public.logs where id = p_log_id;
  if l.id is null then raise exception 'That activity was not found.'; end if;
  if l.user_id = m.id then raise exception 'You cannot react to your own activity.'; end if;
  if v_kind is null then
    delete from public.log_reactions where log_id = l.id and user_id = m.id;
  elsif v_kind not in ('love', 'hmm') then
    raise exception 'Unknown reaction.';
  else
    insert into public.log_reactions (log_id, user_id, kind, created_at) values (l.id, m.id, v_kind, public.app_now())
      on conflict (log_id, user_id) do update set kind = excluded.kind, created_at = excluded.created_at;
  end if;
  return public.reactions_json(l.id, m.id);
end $$;

-- --------------------------------------------------------------- rewards ---

-- Ranks used to run on hours. Those functions are retired.
drop function if exists public.get_leaderboard(text);
drop function if exists public.rank_minutes(uuid, date, date);
drop function if exists public.log_rank(uuid, int);

-- Ranks by points, 1 point per completed week (every goal met):
-- Iron 0, Bronze 2, Silver 4, Gold 7, Platinum 10, Diamond 13, Champion 18.
create or replace function public.rank_index(p_points int) returns int
language sql immutable as $$
  select case when p_points >= 18 then 6 when p_points >= 13 then 5 when p_points >= 10 then 4
              when p_points >= 7 then 3 when p_points >= 4 then 2 when p_points >= 2 then 1 else 0 end
$$;

-- What each bar colour and frame needs (the best rank a member has ever reached).
create or replace function public.bar_unlock(p text) returns int
language sql immutable as $$
  select case p when 'forest' then 0 when 'ocean' then 1 when 'slate' then 2 when 'royal' then 3 when 'midnight' then 4 end
$$;
create or replace function public.frame_unlock(p text) returns int
language sql immutable as $$
  select case p when 'none' then 0 when 'corners' then 2 when 'keyline' then 4 when 'ice' then 5 when 'champion' then 6 end
$$;

-- Points: the number of completed weeks (every goal met) between two Mondays.
create or replace function public.rank_points(p_user uuid, p_from date, p_to date) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from (
    select distinct g.week_start from public.goals g
    where g.user_id = p_user and g.week_start >= p_from and g.week_start < p_to) w
  where public.week_complete(p_user, w.week_start)
$$;

-- A member's rank this season. Each new season starts with a share of the points the member
-- finished the last one with (soft reset). Unlocks follow the best rank ever reached.
create or replace function public.rank_state(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.settings; v_tz text; v_len int; v_cur date; v_season int; i int;
  v_total int := 0; v_carry int := 0; v_earned int := 0; v_peak int := 0; v_from date;
begin
  select * into s from public.settings where id = 1;
  select timezone into v_tz from public.profiles where id = p_user;
  v_len := s.season_weeks * 7;
  v_cur := public.week_of(coalesce(v_tz, 'Australia/Melbourne'));
  v_season := greatest(0, floor((v_cur - s.rewards_start)::numeric / v_len))::int;
  for i in 0..v_season loop
    v_carry := case when i = 0 then 0 else least(s.season_keep_points, v_total * s.season_keep_pct / 100) end;
    v_from := s.rewards_start + i * v_len;
    v_earned := public.rank_points(p_user, v_from, v_from + v_len);
    v_total := v_carry + v_earned;
    v_peak := greatest(v_peak, public.rank_index(v_total));
  end loop;
  return jsonb_build_object(
    'season', v_season + 1, 'season_start', s.rewards_start + v_season * v_len,
    'season_end', s.rewards_start + (v_season + 1) * v_len - 1,
    'carried', v_carry, 'earned', v_earned, 'points', v_total,
    'rank', public.rank_index(v_total), 'peak', v_peak);
end $$;

-- Badges: earned once, kept for good. Counted from the same start as ranks.
create or replace function public.badges_of(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.settings; p public.profiles; v_cur date; w date;
  v_max_sessions int; v_extras int; v_now_sessions int;
  v_run int := 0; v_best int := 0; v_done int := 0; v_raised boolean := false; v_prev int; v_decl int;
  b jsonb := '[]'::jsonb;
begin
  select * into s from public.settings where id = 1;
  select * into p from public.profiles where id = p_user;
  if p.id is null then return b; end if;
  v_cur := public.week_of(p.timezone);
  select coalesce(max(c), 0) into v_max_sessions from (
    select count(*) c from public.logs where user_id = p_user and week_start >= s.rewards_start group by week_start) x;
  select count(*) into v_extras from public.logs where user_id = p_user and extra and week_start >= s.rewards_start;
  select count(*) into v_now_sessions from public.logs where user_id = p_user and week_start = v_cur;
  select coalesce(sum(target), 0) into v_prev from public.goals where user_id = p_user and week_start = s.rewards_start - 7;
  w := s.rewards_start;
  while w <= v_cur loop
    select coalesce(sum(target), 0) into v_decl from public.goals where user_id = p_user and week_start = w;
    if public.week_complete(p_user, w) then
      v_done := v_done + 1; v_run := v_run + 1; v_best := greatest(v_best, v_run);
      if v_prev > 0 and v_decl > v_prev then v_raised := true; end if;
    elsif w = v_cur or public.on_leave(p_user, w)
          or exists (select 1 from public.week_rulings r where r.user_id = p_user and r.week_start = w) then
      null; -- still going, or excused: neither adds nor breaks
    else
      v_run := 0;
    end if;
    v_prev := v_decl;
    w := w + 7;
  end loop;
  b := jsonb_build_array(
    jsonb_build_object('key', 'five_week', 'label', '5 IN A WEEK', 'earned', v_max_sessions >= 5, 'progress', format('%s of 5 this week', least(v_now_sessions, 5))),
    jsonb_build_object('key', 'seven_week', 'label', '7 IN A WEEK', 'earned', v_max_sessions >= 7, 'progress', format('%s of 7 this week', least(v_now_sessions, 7))),
    jsonb_build_object('key', 'ten_week', 'label', '10 IN A WEEK', 'earned', v_max_sessions >= 10, 'progress', format('%s of 10 this week', least(v_now_sessions, 10))),
    jsonb_build_object('key', 'raised', 'label', 'RAISED THE BAR', 'earned', v_raised, 'progress', ''),
    jsonb_build_object('key', 'extra_mile', 'label', 'EXTRA MILE', 'earned', v_extras >= 5, 'progress', format('%s of 5 extras', least(v_extras, 5))),
    jsonb_build_object('key', 'streak4', 'label', '4-WEEK STREAK', 'earned', v_best >= 4, 'progress', format('%s of 4 in a row', least(v_run, 4))),
    jsonb_build_object('key', 'streak8', 'label', '8-WEEK STREAK', 'earned', v_best >= 8, 'progress', format('%s of 8 in a row', least(v_run, 8))),
    jsonb_build_object('key', 'streak12', 'label', '12-WEEK STREAK', 'earned', v_best >= 12, 'progress', format('%s of 12 in a row', least(v_run, 12))),
    jsonb_build_object('key', 'done10', 'label', '10 WEEKS DONE', 'earned', v_done >= 10, 'progress', format('%s of 10 weeks', least(v_done, 10))),
    jsonb_build_object('key', 'done25', 'label', '25 WEEKS DONE', 'earned', v_done >= 25, 'progress', format('%s of 25 weeks', least(v_done, 25))),
    jsonb_build_object('key', 'done50', 'label', '50 WEEKS DONE', 'earned', v_done >= 50, 'progress', format('%s of 50 weeks', least(v_done, 50))));
  return b;
end $$;

-- What a member's stamp looks like right now. A choice that is no longer allowed (a session
-- removed after a dispute, say) falls back to the default.
create or replace function public.stamp_style(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles; r jsonb; v_peak int; v_tag text; v_label text := '';
begin
  select * into p from public.profiles where id = p_user;
  r := public.rank_state(p_user);
  v_peak := (r->>'peak')::int;
  v_tag := p.stamp_tag;
  if v_tag not in ('rank', 'none') then
    select x->>'label' into v_label from jsonb_array_elements(public.badges_of(p_user)) x
      where x->>'key' = v_tag and (x->>'earned')::boolean;
    if v_label is null then v_tag := 'rank'; v_label := ''; end if;
  end if;
  return jsonb_build_object(
    'rank', (r->>'rank')::int,
    'bar', case when coalesce(public.bar_unlock(p.stamp_bar), 99) <= v_peak then p.stamp_bar else 'forest' end,
    'frame', case when coalesce(public.frame_unlock(p.stamp_frame), 99) <= v_peak then p.stamp_frame else 'none' end,
    'tag', v_tag, 'tag_label', v_label);
end $$;

create or replace function public.get_rewards() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
begin
  select * into s from public.settings where id = 1;
  return public.rank_state(m.id) || jsonb_build_object(
    'badges', public.badges_of(m.id),
    'style', public.stamp_style(m.id),
    'rewards_start', s.rewards_start, 'season_weeks', s.season_weeks,
    'keep_pct', s.season_keep_pct, 'keep_max', s.season_keep_points);
end $$;

create or replace function public.set_style(p_bar text default null, p_frame text default null, p_tag text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_peak int := (public.rank_state(m.id)->>'peak')::int;
  v_names text[] := array['Iron', 'Bronze', 'Silver', 'Gold', 'Platinum', 'Diamond', 'Champion'];
begin
  if p_bar is not null then
    if public.bar_unlock(p_bar) is null then raise exception 'Unknown bar colour.'; end if;
    if public.bar_unlock(p_bar) > v_peak then raise exception 'That colour unlocks at %.', v_names[public.bar_unlock(p_bar) + 1]; end if;
    update public.profiles set stamp_bar = p_bar where id = m.id;
  end if;
  if p_frame is not null then
    if public.frame_unlock(p_frame) is null then raise exception 'Unknown frame.'; end if;
    if public.frame_unlock(p_frame) > v_peak then raise exception 'That frame unlocks at %.', v_names[public.frame_unlock(p_frame) + 1]; end if;
    update public.profiles set stamp_frame = p_frame where id = m.id;
  end if;
  if p_tag is not null then
    if p_tag not in ('rank', 'none') and not exists (
         select 1 from jsonb_array_elements(public.badges_of(m.id)) x where x->>'key' = p_tag and (x->>'earned')::boolean) then
      raise exception 'You have not earned that badge yet.';
    end if;
    update public.profiles set stamp_tag = p_tag where id = m.id;
  end if;
  return public.get_rewards();
end $$;

-- ------------------------------------------------------------- standings ---

-- This season's standings: points (completed weeks, plus what was kept from last season),
-- then the current streak.
create or replace function public.get_standings() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  r jsonb := public.rank_state(m.id);
  v jsonb;
begin
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', x.id, 'nickname', x.nickname, 'title', x.title, 'avatar_path', x.avatar_path, 'is_me', x.id = m.id,
           'points', x.points, 'tier', x.tier, 'streak', x.streak, 'place', x.place)
           order by x.place, x.nickname), '[]'::jsonb)
    into v
  from (
    select p.id, p.nickname, p.title, p.avatar_path,
      (st.r->>'points')::int as points, (st.r->>'rank')::int as tier, k.streak,
      rank() over (order by (st.r->>'points')::int desc, k.streak desc) as place
    from public.profiles p
    cross join lateral (select public.rank_state(p.id) as r) st
    cross join lateral (select public.streak(p.id) as streak) k
    where p.active
  ) x;
  return jsonb_build_object('season', r->'season', 'season_start', r->'season_start', 'season_end', r->'season_end', 'members', v);
end $$;

-- ----------------------------------------------------------------- swaps ---

create or replace function public.swap_json(w public.goal_swaps, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', w.id, 'user_id', w.user_id, 'nickname', (select nickname from public.profiles where id = w.user_id),
    'week_start', w.week_start, 'from_goal', w.from_goal, 'from_activity', w.from_activity, 'to_activity', w.to_activity,
    'to_category', w.to_category, 'note', w.note, 'status', w.status, 'created_at', w.created_at,
    'decided_name', (select nickname from public.profiles where id = w.decided_by), 'decided_at', w.decided_at,
    'is_mine', w.user_id = p_viewer)
$$;

create or replace function public.get_swaps() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_cur date := public.week_of(m.timezone);
begin
  return jsonb_build_object(
    'week_start', v_cur,
    'locked', public.edit_until(m.id, v_cur) is null,
    'mine', (select coalesce(jsonb_agg(public.swap_json(w, m.id) order by w.created_at desc), '[]'::jsonb)
             from public.goal_swaps w where w.user_id = m.id and w.week_start = v_cur),
    'pending', case when m.is_admin then
                 (select coalesce(jsonb_agg(public.swap_json(w, m.id) order by w.created_at), '[]'::jsonb)
                  from public.goal_swaps w join public.profiles p on p.id = w.user_id
                  where w.status = 'pending' and w.week_start = public.week_of(p.timezone))
               else '[]'::jsonb end);
end $$;

-- Ask to swap one session of a goal for something else. Only after the lock (before it,
-- members change their goals themselves) and only for this week.
create or replace function public.request_swap(p_goal uuid, p_activity text, p_category text, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  g public.goals; v_cur date := public.week_of(m.timezone);
  v_activity text := btrim(coalesce(p_activity, '')); v_left int;
begin
  select * into g from public.goals where id = p_goal and user_id = m.id;
  if g.id is null then raise exception 'That goal was not found.'; end if;
  if g.week_start <> v_cur then raise exception 'Swaps are only for this week''s goals.'; end if;
  if public.edit_until(m.id, v_cur) is not null then
    raise exception 'Your goals are not locked yet, so just change them on the Goals screen.';
  end if;
  if length(v_activity) < 1 or length(v_activity) > 40 then raise exception 'Say what you will do instead (up to 40 characters).'; end if;
  if coalesce(p_category, '') not in ('physical', 'lifestyle', 'recovery') then raise exception 'Unknown activity type.'; end if;
  if lower(v_activity) = lower(g.activity) then raise exception 'That is the same activity.'; end if;
  v_left := g.target - (select count(*) from public.logs l where l.goal_id = g.id)
            - (select count(*) from public.goal_swaps w where w.from_goal = g.id and w.status = 'pending');
  if v_left < 1 then raise exception 'All of "%" is already done or waiting on a swap.', g.activity; end if;
  insert into public.goal_swaps (user_id, week_start, from_goal, from_activity, to_activity, to_category, note, created_at)
    values (m.id, v_cur, g.id, g.activity, v_activity, p_category, left(btrim(coalesce(p_note, '')), 280), public.app_now());
  return public.get_swaps();
end $$;

create or replace function public.cancel_swap(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.profiles := public.me();
begin
  delete from public.goal_swaps where id = p_id and user_id = m.id and status = 'pending';
  if not found then raise exception 'Only a swap still waiting for the Executive can be cancelled.'; end if;
  return public.get_swaps();
end $$;

-- The Executive decides, never on their own swap. Approving moves one session from the old
-- goal to the new activity (adding to a goal of the same name and type if there is one).
create or replace function public.decide_swap(p_id uuid, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  w public.goal_swaps; g public.goals; t public.profiles; v_done int; v_to uuid;
begin
  if not m.is_admin then raise exception 'Only the Executive can decide a swap.'; end if;
  select * into w from public.goal_swaps where id = p_id for update;
  if w.id is null or w.status <> 'pending' then raise exception 'That swap is not waiting for a decision.'; end if;
  if w.user_id = m.id then raise exception 'Another member of the Executive has to decide your own swap.'; end if;
  select * into t from public.profiles where id = w.user_id;
  if w.week_start <> public.week_of(t.timezone) then raise exception 'That week has finished.'; end if;
  if p_approve then
    select * into g from public.goals where id = w.from_goal for update;
    if g.id is null then raise exception 'The goal being swapped no longer exists. Decline this one.'; end if;
    select count(*) into v_done from public.logs where goal_id = g.id;
    if g.target - v_done < 1 then raise exception 'All of "%" is already done, so there is nothing left to swap.', g.activity; end if;
    if g.target = 1 then
      update public.goal_swaps set from_goal = null where from_goal = g.id and id <> w.id;
      delete from public.goals where id = g.id;
    else
      update public.goals set target = target - 1 where id = g.id;
    end if;
    select id into v_to from public.goals
      where user_id = w.user_id and week_start = w.week_start and lower(activity) = lower(w.to_activity) and category = w.to_category
      limit 1;
    if v_to is not null then
      update public.goals set target = least(14, target + 1) where id = v_to;
    else
      insert into public.goals (user_id, week_start, activity, category, target, position, created_at)
        values (w.user_id, w.week_start, w.to_activity, w.to_category, 1,
                coalesce((select max(position) + 1 from public.goals where user_id = w.user_id and week_start = w.week_start), 0),
                public.app_now());
    end if;
  end if;
  update public.goal_swaps set status = case when p_approve then 'approved' else 'declined' end,
    decided_by = m.id, decided_at = public.app_now() where id = w.id;
  return public.get_swaps();
end $$;

-- -------------------------------------------------------------- disputes ---

create or replace function public.money_text(p numeric) returns text
language sql immutable as $$
  select '$' || case when p = trunc(p) then to_char(p, 'FM999990') else to_char(p, 'FM999990.00') end
$$;

-- One dispute as the app shows it, with what the viewer is allowed to do.
create or replace function public.dispute_json(p_id uuid, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d public.disputes; v public.profiles; s public.settings;
  v_party boolean; v_deadline timestamptz; v_seconders jsonb := '[]'::jsonb;
begin
  select * into d from public.disputes where id = p_id;
  if d.id is null then return null; end if;
  select * into v from public.profiles where id = p_viewer;
  select * into s from public.settings where id = 1;
  v_party := coalesce(v.id = d.lodger, false) or coalesce(v.id = d.subject_user, false) or coalesce(v.id = d.seconder, false);
  v_deadline := case when d.ref_at is null then null else d.ref_at + make_interval(days => s.dispute_days) end;
  if d.lodger = v.id and d.status in ('draft', 'advice') then
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', p.nickname) order by p.nickname), '[]'::jsonb)
      into v_seconders from public.profiles p
      where p.active and p.eligible and p.id <> d.lodger and p.id is distinct from d.subject_user;
  end if;
  return jsonb_build_object(
    'id', d.id, 'kind', d.kind, 'status', d.status,
    'lodger', d.lodger, 'lodger_name', (select nickname from public.profiles where id = d.lodger),
    'subject_user', d.subject_user, 'subject_name', (select nickname from public.profiles where id = d.subject_user),
    'subject_label', d.subject_label, 'ledger_id', d.ledger_id, 'log_id', d.log_id, 'goals_week', d.goals_week,
    'log_photo', (select photo_path from public.logs where id = d.log_id),
    'standing', d.standing, 'grounds', d.grounds, 'evidence', d.evidence, 'evidence_paths', to_jsonb(d.evidence_paths),
    'seconder', d.seconder, 'seconder_name', (select nickname from public.profiles where id = d.seconder),
    'seconded_at', d.seconded_at, 'seconder_declined', d.seconder_declined,
    'advice', case when d.lodger = v.id or v.is_ombudsman then d.advice else '' end,
    'advice_name', case when d.lodger = v.id or v.is_ombudsman then (select nickname from public.profiles where id = d.advice_by) end,
    'advice_at', case when d.lodger = v.id or v.is_ombudsman then d.advice_at end,
    'findings', d.findings, 'findings_name', (select nickname from public.profiles where id = d.findings_by), 'findings_at', d.findings_at,
    'decision', d.decision, 'decided_name', (select nickname from public.profiles where id = d.decided_by), 'decided_at', d.decided_at,
    'fee', s.dispute_fee, 'fee_status', (select status from public.ledger where id = d.fee_entry),
    'lodged_at', d.lodged_at, 'created_at', d.created_at, 'ref_at', d.ref_at,
    'deadline', v_deadline, 'past_deadline', v_deadline is not null and public.app_now() > v_deadline,
    'is_mine', d.lodger = v.id,
    'can_edit', d.lodger = v.id and d.status = 'draft',
    'can_ask', d.lodger = v.id and d.status = 'draft'
               and exists (select 1 from public.profiles o where o.is_ombudsman and o.active and o.id <> d.lodger),
    'can_lodge', d.lodger = v.id and d.status = 'draft',
    'can_delete', d.lodger = v.id and d.status in ('draft', 'advice'),
    'can_withdraw', d.lodger = v.id and d.status in ('seconding', 'open'),
    'can_advise', v.is_ombudsman and d.status = 'advice' and d.lodger <> v.id,
    'can_second', d.status = 'seconding' and d.seconder = v.id,
    'can_find', v.is_ombudsman and d.status = 'open' and not v_party,
    'can_decide', v.is_admin and d.status = 'open' and not v_party,
    'seconders', v_seconders);
end $$;

create or replace function public.list_disputes() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v jsonb;
begin
  select coalesce(jsonb_agg(x.j order by x.needs desc, x.closed, x.at desc), '[]'::jsonb) into v
  from (
    select
      (d.status in ('upheld', 'dismissed', 'withdrawn')) as closed,
      coalesce(d.decided_at, d.lodged_at, d.updated_at) as at,
      n.what is not null as needs,
      jsonb_build_object(
        'id', d.id, 'kind', d.kind, 'status', d.status,
        'lodger_name', (select nickname from public.profiles where id = d.lodger),
        'subject_name', (select nickname from public.profiles where id = d.subject_user),
        'subject_label', d.subject_label, 'grounds', left(d.grounds, 140),
        'is_mine', d.lodger = m.id, 'lodged_at', d.lodged_at, 'created_at', d.created_at, 'decided_at', d.decided_at,
        'needs_me', n.what) as j
    from public.disputes d
    cross join lateral (
      select case
        when d.status = 'seconding' and d.seconder = m.id then 'Second or decline'
        when d.status = 'advice' and m.is_ombudsman and d.lodger <> m.id then 'Give advice'
        when d.status = 'open' and m.is_admin and m.id not in (d.lodger, coalesce(d.subject_user, d.lodger), coalesce(d.seconder, d.lodger)) then 'Decide'
        when d.status = 'open' and m.is_ombudsman and d.findings = ''
             and m.id not in (d.lodger, coalesce(d.subject_user, d.lodger), coalesce(d.seconder, d.lodger)) then 'Inquire'
      end as what) n
    where d.lodger = m.id
       or d.status not in ('draft', 'advice')
       or (d.status = 'advice' and m.is_ombudsman)
    order by d.created_at desc
    limit 200
  ) x;
  return jsonb_build_object('disputes', v, 'fee', (select dispute_fee from public.settings where id = 1),
    'days', (select dispute_days from public.settings where id = 1),
    'has_ombudsman', exists (select 1 from public.profiles where is_ombudsman and active));
end $$;

create or replace function public.get_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
begin
  select * into d from public.disputes where id = p_id;
  if d.id is null
     or (d.status = 'draft' and d.lodger <> m.id)
     or (d.status = 'advice' and d.lodger <> m.id and not m.is_ombudsman) then
    raise exception 'That dispute was not found.';
  end if;
  return public.dispute_json(d.id, m.id);
end $$;

-- Start or update a draft. What is being disputed is fixed when the draft is
-- started: a Kitty entry (p_ref = its id), a session (a log id), someone's goals
-- for a week ("<member id>:<monday>"), or anything else (no p_ref).
create or replace function public.save_dispute(p_id uuid default null, p_kind text default null, p_ref text default null,
  p_standing text default null, p_seconder uuid default null, p_grounds text default '', p_evidence text default '',
  p_evidence_paths jsonb default '[]'::jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; e public.ledger; l public.logs; g public.goals; t public.profiles;
  v_paths text[]; v_week date; v_total int; v_existing uuid; v_standing text := coalesce(p_standing, 'affected');
begin
  if v_standing not in ('affected', 'seconded', 'attorney') then raise exception 'Choose your standing.'; end if;
  if v_standing = 'attorney' and not m.is_attorney then raise exception 'Only the Attorney-General can lodge without a seconder.'; end if;
  select coalesce(array_agg(x), '{}') into v_paths from jsonb_array_elements_text(coalesce(p_evidence_paths, '[]'::jsonb)) x;
  if array_length(v_paths, 1) > 3 then raise exception 'Add up to 3 photos of evidence.'; end if;
  if exists (select 1 from unnest(v_paths) x where x not like (m.id::text || '/%')) then
    raise exception 'Evidence photos must be your own uploads.';
  end if;

  if p_id is null then
    d.id := gen_random_uuid();
    d.lodger := m.id;
    d.kind := p_kind;
    if p_kind = 'forfeit' then
      select * into e from public.ledger where id = nullif(p_ref, '')::uuid;
      if e.id is null then raise exception 'That Kitty entry was not found.'; end if;
      select * into t from public.profiles where id = e.user_id;
      d.ledger_id := e.id; d.subject_user := e.user_id; d.ref_at := e.created_at;
      d.subject_label := case when e.kind = 'forfeit' then 'Forfeit, week of ' || to_char(e.week_start, 'FMDD Mon')
                              else coalesce(nullif(e.note, ''), 'Fee') end
                         || ' · ' || t.nickname || ' · ' || public.money_text(e.amount);
    elsif p_kind = 'log' then
      select * into l from public.logs where id = nullif(p_ref, '')::uuid;
      if l.id is null then raise exception 'That session was not found.'; end if;
      if l.user_id = m.id then raise exception 'You cannot dispute your own session.'; end if;
      select * into g from public.goals where id = l.goal_id;
      select * into t from public.profiles where id = l.user_id;
      d.log_id := l.id; d.subject_user := l.user_id; d.ref_at := l.logged_at;
      d.subject_label := t.nickname || ': ' || coalesce(g.activity, l.activity) || case when l.extra then ' (extra)' else '' end
                         || ', ' || l.duration_min || ' min, '
                         || to_char(l.logged_at at time zone t.timezone, 'Dy FMDD Mon FMHH12:MI am');
    elsif p_kind = 'goals' then
      select * into t from public.profiles where id = nullif(split_part(coalesce(p_ref, ''), ':', 1), '')::uuid;
      v_week := nullif(split_part(coalesce(p_ref, ''), ':', 2), '')::date;
      if t.id is null or v_week is null then raise exception 'Those goals were not found.'; end if;
      if t.id = m.id then raise exception 'You cannot dispute your own goals.'; end if;
      select coalesce(sum(target), 0) into v_total from public.goals where user_id = t.id and week_start = v_week;
      if v_total = 0 then raise exception '% declared no goals that week.', t.nickname; end if;
      d.goals_week := v_week; d.subject_user := t.id; d.ref_at := public.lock_at(v_week, t.timezone);
      d.subject_label := t.nickname || '''s goals, week of ' || to_char(v_week, 'FMDD Mon') || ' (' || v_total || ' declared)';
    elsif p_kind = 'other' then
      d.subject_label := '';
    else
      raise exception 'Choose what you are disputing.';
    end if;
    -- Opening the same thing again picks up the draft already started.
    if d.kind <> 'other' then
      select x.id into v_existing from public.disputes x
        where x.lodger = m.id and x.status in ('draft', 'advice') and x.kind = d.kind
          and x.ledger_id is not distinct from d.ledger_id and x.log_id is not distinct from d.log_id
          and x.goals_week is not distinct from d.goals_week and x.subject_user is not distinct from d.subject_user
        limit 1;
      if v_existing is not null then return public.dispute_json(v_existing, m.id); end if;
    end if;
    insert into public.disputes (id, lodger, kind, ledger_id, log_id, goals_week, subject_user, subject_label, ref_at, created_at, updated_at)
      values (d.id, d.lodger, d.kind, d.ledger_id, d.log_id, d.goals_week, d.subject_user, d.subject_label, d.ref_at, public.app_now(), public.app_now());
  else
    select * into d from public.disputes where id = p_id;
    if d.id is null or d.lodger <> m.id then raise exception 'That dispute was not found.'; end if;
    if d.status <> 'draft' then raise exception 'This dispute can no longer be changed.'; end if;
  end if;

  if p_seconder is not null and not exists (
       select 1 from public.profiles p where p.id = p_seconder and p.active and p.eligible
         and p.id <> m.id and p.id is distinct from d.subject_user) then
    raise exception 'That member cannot second this dispute.';
  end if;
  update public.disputes set
    standing = v_standing,
    seconder = case when v_standing = 'seconded' then p_seconder else null end,
    grounds = left(btrim(coalesce(p_grounds, '')), 2000),
    evidence = left(btrim(coalesce(p_evidence, '')), 2000),
    evidence_paths = v_paths,
    updated_at = public.app_now()
  where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.delete_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
begin
  delete from public.disputes where id = p_id and lodger = m.id and status in ('draft', 'advice');
  if not found then raise exception 'Only a draft you have not lodged can be deleted.'; end if;
  return public.list_disputes();
end $$;

-- Before lodging, a member can send the draft to the Ombudsman for advice. No fee.
create or replace function public.ask_ombudsman(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
begin
  select * into d from public.disputes where id = p_id and lodger = m.id;
  if d.id is null then raise exception 'That dispute was not found.'; end if;
  if d.status <> 'draft' then raise exception 'This dispute is not a draft.'; end if;
  if length(d.grounds) < 10 then raise exception 'Write the grounds first, so the Ombudsman knows what it is about.'; end if;
  if not exists (select 1 from public.profiles where is_ombudsman and active and id <> m.id) then
    raise exception 'No Ombudsman has been set yet. The Executive sets one under More, Members.';
  end if;
  update public.disputes set status = 'advice', updated_at = public.app_now() where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.give_advice(p_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  if not m.is_ombudsman then raise exception 'Only the Ombudsman can do that.'; end if;
  select * into d from public.disputes where id = p_id;
  if d.id is null or d.status <> 'advice' then raise exception 'That dispute is not waiting for advice.'; end if;
  if d.lodger = m.id then raise exception 'Another Ombudsman has to advise on your own dispute.'; end if;
  if length(v_note) < 2 then raise exception 'Write your advice.'; end if;
  update public.disputes set status = 'draft', advice = left(v_note, 2000), advice_by = m.id, advice_at = public.app_now(),
    updated_at = public.app_now() where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

-- Lodging opens the dispute and adds the handling fee to the Kitty. If the member
-- is not directly affected, it waits for the chosen member to second it first.
create or replace function public.lodge_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; s public.settings; v_fee uuid;
begin
  select * into d from public.disputes where id = p_id and lodger = m.id for update;
  if d.id is null then raise exception 'That dispute was not found.'; end if;
  if d.status <> 'draft' then raise exception 'This dispute has already been lodged.'; end if;
  select * into s from public.settings where id = 1;
  if length(d.grounds) < 10 then raise exception 'Explain the grounds of the dispute.'; end if;
  if d.ref_at is not null and public.app_now() > d.ref_at + make_interval(days => s.dispute_days) then
    raise exception 'Disputes have to be lodged within % days, and this one closed on %.', s.dispute_days,
      to_char((d.ref_at + make_interval(days => s.dispute_days)) at time zone m.timezone, 'Dy FMDD Mon');
  end if;
  if d.standing = 'affected' and d.kind <> 'other' and d.subject_user is distinct from m.id then
    raise exception 'You are not directly affected by this, so another member has to second it.';
  end if;
  if d.standing = 'attorney' and not m.is_attorney then
    raise exception 'Only the Attorney-General can lodge without a seconder.';
  end if;
  if d.standing = 'seconded' then
    if d.seconder is null then raise exception 'Choose a member to second this dispute.'; end if;
    update public.disputes set status = 'seconding', lodged_at = public.app_now(), updated_at = public.app_now() where id = d.id;
    return public.dispute_json(d.id, m.id);
  end if;
  if s.dispute_fee > 0 then
    insert into public.ledger (user_id, kind, amount, note, status, due_date, created_at)
      values (m.id, 'fee', s.dispute_fee, left('Dispute fee: ' || coalesce(nullif(d.subject_label, ''), 'dispute'), 140), 'owed',
              (public.app_now() at time zone m.timezone)::date + s.forfeit_due_days, public.app_now())
      returning id into v_fee;
  end if;
  update public.disputes set status = 'open', lodged_at = public.app_now(), fee_entry = v_fee, updated_at = public.app_now() where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.second_dispute(p_id uuid, p_accept boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; s public.settings; l public.profiles; v_fee uuid;
begin
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'seconding' or d.seconder is distinct from m.id then
    raise exception 'That dispute is not waiting for you to second it.';
  end if;
  if not p_accept then
    update public.disputes set status = 'draft', seconder = null, lodged_at = null, seconder_declined = m.nickname,
      updated_at = public.app_now() where id = d.id;
    return public.dispute_json(d.id, m.id);
  end if;
  select * into s from public.settings where id = 1;
  select * into l from public.profiles where id = d.lodger;
  if s.dispute_fee > 0 then
    insert into public.ledger (user_id, kind, amount, note, status, due_date, created_at)
      values (d.lodger, 'fee', s.dispute_fee, left('Dispute fee: ' || coalesce(nullif(d.subject_label, ''), 'dispute'), 140), 'owed',
              (public.app_now() at time zone l.timezone)::date + s.forfeit_due_days, public.app_now())
      returning id into v_fee;
  end if;
  update public.disputes set status = 'open', seconded_at = public.app_now(), fee_entry = v_fee, updated_at = public.app_now()
    where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

-- The Ombudsman's inquiry: findings and a recommendation for the Executive.
create or replace function public.add_findings(p_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  if not m.is_ombudsman then raise exception 'Only the Ombudsman can do that.'; end if;
  select * into d from public.disputes where id = p_id;
  if d.id is null or d.status <> 'open' then raise exception 'That dispute is not open.'; end if;
  if m.id in (d.lodger, coalesce(d.subject_user, d.lodger), coalesce(d.seconder, d.lodger)) then
    raise exception 'You are part of this dispute, so you cannot inquire into it.';
  end if;
  if length(v_note) < 2 then raise exception 'Write your findings.'; end if;
  update public.disputes set findings = left(v_note, 2000), findings_by = m.id, findings_at = public.app_now(),
    updated_at = public.app_now() where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

-- The Executive decides. Upheld: the fee is waived, a disputed forfeit or fee is
-- waived, and a disputed session is removed from the record.
create or replace function public.decide_dispute(p_id uuid, p_uphold boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  if not m.is_admin then raise exception 'Only the Executive can decide a dispute.'; end if;
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'open' then raise exception 'That dispute is not open.'; end if;
  if m.id in (d.lodger, coalesce(d.subject_user, d.lodger), coalesce(d.seconder, d.lodger)) then
    raise exception 'You are part of this dispute, so someone else has to decide it.';
  end if;
  if length(v_note) < 2 then raise exception 'Give a short reason for the decision.'; end if;
  if p_uphold then
    update public.ledger set status = 'waived' where id = d.fee_entry;
    if d.kind = 'forfeit' then update public.ledger set status = 'waived' where id = d.ledger_id; end if;
    if d.kind = 'log' then delete from public.logs where id = d.log_id; end if;
  end if;
  update public.disputes set status = case when p_uphold then 'upheld' else 'dismissed' end,
    decision = left(v_note, 2000), decided_by = m.id, decided_at = public.app_now(), updated_at = public.app_now()
    where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

-- Withdrawing does not refund the fee once a dispute is open.
create or replace function public.withdraw_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
begin
  update public.disputes set status = 'withdrawn', updated_at = public.app_now()
    where id = p_id and lodger = m.id and status in ('seconding', 'open');
  if not found then raise exception 'Only a lodged dispute that is still open can be withdrawn.'; end if;
  return public.dispute_json(p_id, m.id);
end $$;

-- ----------------------------------------------------------------- admin ---

create or replace function public.list_members() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v jsonb;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select coalesce(jsonb_agg(jsonb_build_object(
           'id', p.id, 'nickname', p.nickname, 'title', p.title, 'timezone', p.timezone, 'eligible', p.eligible,
           'is_admin', p.is_admin, 'can_manage_kitty', p.can_manage_kitty, 'active', p.active,
           'is_ombudsman', p.is_ombudsman, 'is_attorney', p.is_attorney, 'avatar_path', p.avatar_path,
           'sort_order', p.sort_order, 'joined_at', p.joined_at, 'email', u.email, 'is_me', p.id = m.id)
           order by p.sort_order nulls last, p.joined_at), '[]'::jsonb)
    into v
    from public.profiles p left join auth.users u on u.id = p.id;
  return v;
end $$;

create or replace function public.update_member(p_user uuid, p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles;
  v_nick text; v_admin boolean; v_active boolean;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select * into t from public.profiles where id = p_user;
  if t.id is null then raise exception 'Member not found.'; end if;

  v_nick := coalesce(nullif(btrim(coalesce(p_patch->>'nickname', '')), ''), t.nickname);
  if length(v_nick) > 20 then raise exception 'Names can be up to 20 characters.'; end if;
  if exists (select 1 from public.profiles where lower(nickname) = lower(v_nick) and id <> t.id) then
    raise exception 'Someone already has that name.';
  end if;
  v_admin := coalesce((p_patch->>'is_admin')::boolean, t.is_admin);
  v_active := coalesce((p_patch->>'active')::boolean, t.active);
  if t.id = m.id and (not v_admin or not v_active) then
    raise exception 'You cannot remove your own admin access. Ask the other admin.';
  end if;

  update public.profiles set
    nickname = v_nick,
    title = case when p_patch ? 'title' then left(btrim(coalesce(p_patch->>'title', '')), 30) else title end,
    timezone = case when p_patch ? 'timezone' then public.safe_tz(p_patch->>'timezone') else timezone end,
    eligible = coalesce((p_patch->>'eligible')::boolean, eligible),
    is_admin = v_admin,
    can_manage_kitty = coalesce((p_patch->>'can_manage_kitty')::boolean, can_manage_kitty),
    is_ombudsman = coalesce((p_patch->>'is_ombudsman')::boolean, is_ombudsman),
    is_attorney = coalesce((p_patch->>'is_attorney')::boolean, is_attorney),
    active = v_active,
    sort_order = case when p_patch ? 'sort_order' then nullif(p_patch->>'sort_order', '')::int else sort_order end
  where id = t.id;
  return public.list_members();
end $$;

create or replace function public.get_admin_settings() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select * into s from public.settings where id = 1;
  return to_jsonb(s);
end $$;

create or replace function public.update_settings(p_patch jsonb) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
  v_code text;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select * into s from public.settings where id = 1 for update;
  if p_patch ? 'group_name' then
    s.group_name := left(btrim(coalesce(p_patch->>'group_name', '')), 40);
    if s.group_name = '' then raise exception 'The group needs a name.'; end if;
  end if;
  if p_patch ? 'min_goals' then s.min_goals := (p_patch->>'min_goals')::int; end if;
  if p_patch ? 'min_physical_minutes' then s.min_physical_minutes := (p_patch->>'min_physical_minutes')::int; end if;
  if p_patch ? 'forfeit_per_member' then s.forfeit_per_member := (p_patch->>'forfeit_per_member')::numeric; end if;
  if p_patch ? 'forfeit_due_days' then s.forfeit_due_days := (p_patch->>'forfeit_due_days')::int; end if;
  if p_patch ? 'leave_min_days' then s.leave_min_days := (p_patch->>'leave_min_days')::int; end if;
  if p_patch ? 'dispute_fee' then s.dispute_fee := (p_patch->>'dispute_fee')::numeric; end if;
  if p_patch ? 'dispute_days' then s.dispute_days := (p_patch->>'dispute_days')::int; end if;
  if p_patch ? 'season_keep_pct' then s.season_keep_pct := (p_patch->>'season_keep_pct')::int; end if;
  if p_patch ? 'season_keep_points' then s.season_keep_points := (p_patch->>'season_keep_points')::int; end if;
  if p_patch ? 'first_week_grace' then s.first_week_grace := coalesce((p_patch->>'first_week_grace')::boolean, s.first_week_grace); end if;
  if p_patch ? 'join_code' then
    v_code := upper(btrim(coalesce(p_patch->>'join_code', '')));
    if length(v_code) < 6 or length(v_code) > 24 then raise exception 'The join code needs 6 to 24 characters.'; end if;
    s.join_code := v_code;
  end if;
  if s.min_goals < 0 or s.min_goals > 30 then raise exception 'Minimum goals must be between 0 and 30.'; end if;
  if s.min_physical_minutes < 0 or s.min_physical_minutes > 240 then raise exception 'Minimum minutes must be between 0 and 240.'; end if;
  if s.forfeit_per_member < 0 or s.forfeit_per_member > 1000 then raise exception 'The forfeit per member must be between 0 and 1000.'; end if;
  if s.forfeit_due_days < 0 or s.forfeit_due_days > 90 then raise exception 'Days to pay must be between 0 and 90.'; end if;
  if s.leave_min_days < 1 or s.leave_min_days > 7 then raise exception 'Leave days needed must be between 1 and 7.'; end if;
  if s.dispute_fee < 0 or s.dispute_fee > 1000 then raise exception 'The dispute fee must be between 0 and 1000.'; end if;
  if s.dispute_days < 1 or s.dispute_days > 90 then raise exception 'Days to lodge a dispute must be between 1 and 90.'; end if;
  if s.season_keep_pct < 0 or s.season_keep_pct > 100 then raise exception 'The share of hours kept must be between 0 and 100.'; end if;
  if s.season_keep_points < 0 or s.season_keep_points > 100 then raise exception 'The most points kept must be between 0 and 100.'; end if;
  update public.settings set group_name = s.group_name, min_goals = s.min_goals,
    min_physical_minutes = s.min_physical_minutes, forfeit_per_member = s.forfeit_per_member,
    forfeit_due_days = s.forfeit_due_days, join_code = s.join_code, first_week_grace = s.first_week_grace,
    leave_min_days = s.leave_min_days, dispute_fee = s.dispute_fee, dispute_days = s.dispute_days,
    season_keep_pct = s.season_keep_pct, season_keep_points = s.season_keep_points
  where id = 1;
  return to_jsonb(s);
end $$;

-- ----------------------------------------------------------- permissions ---

-- Only signed-in people can call the app's functions; the helper functions
-- cannot be called from outside at all (is_member is the exception, because
-- the photo storage rules use it).
do $$
declare
  r record;
  api text[] := array['get_state', 'join_group', 'update_my_profile', 'get_week', 'save_goals', 'log_activity',
    'undo_log', 'get_group', 'get_member', 'get_kitty', 'issue_forfeit', 'excuse_week', 'add_entry', 'set_paid',
    'delete_entry', 'list_members', 'update_member', 'get_admin_settings', 'update_settings', 'is_member',
    'get_leave', 'request_leave', 'cancel_leave', 'decide_leave', 'get_standings', 'get_feed', 'react_to_log',
    'get_swaps', 'request_swap', 'cancel_swap', 'decide_swap',
    'log_extra', 'set_avatar', 'set_member_avatar', 'get_rewards', 'set_style', 'list_disputes', 'get_dispute', 'save_dispute', 'delete_dispute', 'ask_ombudsman', 'give_advice', 'lodge_dispute',
    'second_dispute', 'add_findings', 'decide_dispute', 'withdraw_dispute'];
  internal text[] := array['app_now', 'safe_tz', 'week_of', 'lock_at', 'me', 'week_complete', 'streak', 'edit_until',
    'leave_days', 'on_leave', 'eligible_count', 'roll_goals', 'dispute_json', 'money_text', 'reactions_json',
    'rank_index', 'bar_unlock', 'frame_unlock', 'rank_points', 'rank_state', 'badges_of', 'stamp_style', 'log_rank',
    'swap_json'];
begin
  for r in
    select p.oid::regprocedure as sig, p.proname
    from pg_proc p join pg_namespace n on n.oid = p.pronamespace
    where n.nspname = 'public' and (p.proname = any (api) or p.proname = any (internal))
  loop
    execute format('revoke all on function %s from public, anon, authenticated', r.sig);
    if r.proname = any (api) then
      execute format('grant execute on function %s to authenticated', r.sig);
    end if;
  end loop;
end $$;

-- ------------------------------------------------------------ photo store ---

insert into storage.buckets (id, name, public) values ('proof', 'proof', false)
on conflict (id) do nothing;

drop policy if exists "bros upload own proof" on storage.objects;
create policy "bros upload own proof" on storage.objects
  for insert to authenticated
  with check (bucket_id = 'proof' and public.is_member() and (storage.foldername(name))[1] = auth.uid()::text);

drop policy if exists "bros view proof" on storage.objects;
create policy "bros view proof" on storage.objects
  for select to authenticated
  using (bucket_id = 'proof' and public.is_member());

-- Tell the API layer to pick up the new functions straight away.
notify pgrst, 'reload schema';
