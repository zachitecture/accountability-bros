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
-- Clause 23: the handling fee for lodging a dispute, and how many days there are to lodge one.
alter table public.settings add column if not exists dispute_fee numeric(10,2) not null default 15;
alter table public.settings add column if not exists dispute_days int not null default 7;
-- Ranks: completed weeks count from this Monday. Seasons are this many weeks long; at the start
-- of a new season a member keeps this share of their points, up to season_keep_points.
alter table public.settings add column if not exists rewards_start date not null default '2026-11-23';
alter table public.settings add column if not exists season_weeks int not null default 13;
alter table public.settings add column if not exists season_keep_pct int not null default 50;
alter table public.settings add column if not exists season_keep_max int not null default 100; -- from when ranks were hours; unused
alter table public.settings add column if not exists season_keep_points int not null default 9;
-- Amounts from the Terms of Reference effective 30 November 2026 (Appendix 2).
--   forfeit_amount   missed goals, a flat amount (Clause 17(a)); forfeit_per_member is no longer used
--   weekly_cap       missed goals + late declaration + late proof, for one week (Clause 17(e))
--   late_fee_24/72/after   late declaration within 24 h, within 72 h, later or never (Clause 17(b))
--   activation_fee   added to the late fee to take a missed week as Unpaid Leave (Clause 20(a))
--   annual_leave_weeks    Annual Leave per calendar year (Clause 19(a))
alter table public.settings add column if not exists forfeit_amount numeric(10,2) not null default 50;
alter table public.settings add column if not exists weekly_cap numeric(10,2) not null default 50;
alter table public.settings add column if not exists late_fee_24 numeric(10,2) not null default 10;
alter table public.settings add column if not exists late_fee_72 numeric(10,2) not null default 20;
alter table public.settings add column if not exists late_fee_after numeric(10,2) not null default 50;
alter table public.settings add column if not exists late_proof_fee numeric(10,2) not null default 10;
alter table public.settings add column if not exists reused_proof_fee numeric(10,2) not null default 50;
alter table public.settings add column if not exists activation_fee numeric(10,2) not null default 20;
alter table public.settings add column if not exists annual_leave_weeks int not null default 4;
-- The Monday the Terms took effect. Weeks before it keep the earlier rules: a forfeit worked out
-- then ($5 x Eligible Members) keeps that amount (Clause 32(b)), and automatic Unpaid Leave only
-- counts missed weeks from this date on.
alter table public.settings add column if not exists terms_start date not null default '2026-11-30';
alter table public.settings alter column dispute_fee set default 10;
alter table public.settings alter column min_physical_minutes set default 20;
-- Once only: bring the dispute fee ($10) and the Physical minimum (over 20 minutes) in line
-- with the Terms. After this has run, changes made under More, Rules are left alone.
alter table public.settings add column if not exists terms_2026_applied boolean not null default false;
update public.settings set dispute_fee = 10, min_physical_minutes = 20, terms_2026_applied = true
  where id = 1 and not terms_2026_applied;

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
-- The Treasurer: last in line to approve a swap or decide a dispute (Clauses 12 and 23(d)).
alter table public.profiles add column if not exists is_treasurer boolean not null default false;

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
-- A general goal (e.g. "Cardio"): any activity of that kind counts, and different activities
-- each count even on the same day (Clauses 12 and 15(a)).
alter table public.goals add column if not exists generic boolean not null default false;
-- Double sessions declared by End of Day Monday (e.g. a training plan): a second session of
-- the same activity on the same day counts (Clause 15(a)).
alter table public.goals add column if not exists doubles boolean not null default false;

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
-- Proof posted more than 24 hours after the activity (Clause 17(c)). The $10 fee goes in the Kitty
-- when the entry is made (a ledger entry with this log's id), within the weekly cap.
alter table public.logs add column if not exists late_proof boolean not null default false;
-- When the activity was done. An activity counts for the Day it was done, not the day it was
-- logged (Clause 14): local_day and week_start follow this. Blank on entries made before members
-- could log an earlier Day; those were done when they were logged, so read it as logged_at.
alter table public.logs add column if not exists done_at timestamptz;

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
-- 'refunded' = a dispute fee that was paid, then the dispute succeeded: the Treasurer pays it back.
alter table public.ledger drop constraint if exists ledger_status_check;
alter table public.ledger add constraint ledger_status_check check (status in ('owed', 'paid', 'waived', 'refunded'));
-- Kinds of entry (Appendix 2). Late declaration and late proof fees count toward the weekly cap;
-- a reused-proof forfeit is on top of it; 'activation' is the late fee + $20 for activated Unpaid Leave.
alter table public.ledger drop constraint if exists ledger_kind_check;
alter table public.ledger add constraint ledger_kind_check
  check (kind in ('forfeit', 'fee', 'other', 'late_declaration', 'late_proof', 'reused_proof', 'activation'));
create unique index if not exists ledger_one_forfeit_per_week
  on public.ledger (user_id, week_start) where kind = 'forfeit';
-- The entry a late proof fee is for, so undoing or clearing that entry takes the fee with it.
alter table public.ledger add column if not exists log_id uuid references public.logs (id) on delete set null;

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

-- Leave under Clause 19 of the Terms. "approved_until" is the last day that counts:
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
-- From the Terms effective 30 Nov 2026, leave is taken in whole weeks (by_week): start_date is a
-- Monday, end_date and approved_until are Sundays. Older leave (by_week false) was booked by the
-- day and still counts the old way, as a leave week when it covers leave_min_days of the week.
--   kind 'unpaid'   beyond the Annual Leave entitlement, or activated after a missed Monday
--   source          'requested' or 'activated' (Clause 20(a), with a fee)
--   certificate_path   a photo of a medical certificate, for Sick Leave beyond one week
alter table public.leave_requests add column if not exists by_week boolean not null default false;
alter table public.leave_requests add column if not exists source text not null default 'requested';
alter table public.leave_requests add column if not exists certificate_path text;
alter table public.leave_requests add column if not exists fee_entry uuid references public.ledger (id) on delete set null;
alter table public.leave_requests drop constraint if exists leave_requests_kind_check;
alter table public.leave_requests add constraint leave_requests_kind_check check (kind in ('annual', 'sick', 'unpaid'));

-- Requests for the Executive's prior approval (Clauses 12 and 15(a)):
--   swap     after the lock, swap one session of a goal for something else, only for an injury
--   double   a second session of the same activity today
-- The President or VP decides; with no answer after 24 hours the Attorney General can too, and
-- after another 24 hours the Treasurer. Nobody decides their own.
create table if not exists public.approval_requests (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date not null,
  kind text not null check (kind in ('swap', 'double')),
  goal_id uuid references public.goals (id) on delete set null,
  from_activity text not null,
  to_activity text,
  to_category text check (to_category in ('physical', 'lifestyle', 'recovery')),
  day date,
  reason text not null default '',
  status text not null default 'pending' check (status in ('pending', 'approved', 'declined', 'cancelled')),
  decided_by uuid references public.profiles (id) on delete set null,
  decided_at timestamptz,
  decision_note text not null default '',
  used_log uuid references public.logs (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists approval_requests_user_week on public.approval_requests (user_id, week_start);
alter table public.approval_requests enable row level security;
revoke all on table public.approval_requests from anon, authenticated;

-- Changes the Executive makes to a member's record to fix a technical fault, and sessions removed
-- by a dispute verdict. Everyone can see them on that member's record (Clause 14).
create table if not exists public.record_changes (
  id uuid primary key default gen_random_uuid(),
  user_id uuid not null references public.profiles (id) on delete cascade,
  week_start date,
  what text not null,
  reason text not null,
  changed_by uuid references public.profiles (id) on delete set null,
  created_at timestamptz not null default now()
);
create index if not exists record_changes_user on public.record_changes (user_id, created_at);
alter table public.record_changes enable row level security;
revoke all on table public.record_changes from anon, authenticated;

-- Notices of Dispute under Clause 23.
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
-- Clause 23 from 30 Nov 2026. After lodging (and seconding), a dispute goes:
--   fee        the $10 handling fee is owed; the dispute has no effect until it is paid (23(f))
--   mediation  the Ombudsman (or the Attorney General, 23(e)) reviews and mediates ('open' is the
--              same stage for disputes lodged before this change)
--   agreed     the members agreed a resolution: the Attorney General records it, and the
--              Executive confirms it if it waives or reduces a forfeit (23(c))
--   decision   mediation failed and was reported: the President or VP decides, then after
--              24 hours each the Attorney General, then the Treasurer; after that a weighted vote
--   resolved   closed by an agreed resolution
alter table public.disputes drop constraint if exists disputes_status_check;
alter table public.disputes add constraint disputes_status_check check (status in ('draft', 'advice', 'seconding',
  'fee', 'open', 'mediation', 'agreed', 'decision', 'upheld', 'dismissed', 'resolved', 'withdrawn'));
--   fee_type   'own': about the lodger's own matter, or seeks to cancel or reduce a forfeit ($10)
--              'other': alleges another member failed to comply (no fee)
alter table public.disputes add column if not exists fee_type text not null default 'own';
alter table public.disputes add column if not exists ref_date date;           -- date of the event, for "something else"
alter table public.disputes add column if not exists about_ombudsman boolean not null default false;
alter table public.disputes add column if not exists valid_at timestamptz;     -- fee paid (or none needed)
alter table public.disputes add column if not exists agreement text not null default '';
alter table public.disputes add column if not exists agreement_amount numeric(10,2); -- the disputed forfeit becomes this
alter table public.disputes add column if not exists agreement_refund boolean not null default false;
alter table public.disputes add column if not exists agreed_by uuid references public.profiles (id) on delete set null;
alter table public.disputes add column if not exists agreed_at timestamptz;
alter table public.disputes add column if not exists recorded_by uuid references public.profiles (id) on delete set null;
alter table public.disputes add column if not exists recorded_at timestamptz;
alter table public.disputes add column if not exists confirmed_by uuid references public.profiles (id) on delete set null;
alter table public.disputes add column if not exists confirmed_at timestamptz;
alter table public.disputes add column if not exists reported_at timestamptz;
alter table public.disputes add column if not exists decided_how text not null default ''; -- 'officer', 'frivolous', 'vote'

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

-- The earliest Day a member can log an activity for: Monday of this Week; and on a Monday,
-- Monday of last Week, since proof for a Week can be posted until End of Day Monday (Clause 14).
create or replace function public.log_from(p_tz text) returns date
language sql stable set search_path = public as $$
  select case when (public.app_now() at time zone p_tz)::date = public.week_of(p_tz)
              then public.week_of(p_tz) - 7 else public.week_of(p_tz) end
$$;

-- Check the Day a session is logged for: no later than today and no earlier than log_from.
-- No Day given means today.
create or replace function public.log_day(p_tz text, p_day date) returns date
language plpgsql stable set search_path = public as $$
declare
  v_today date := (public.app_now() at time zone p_tz)::date;
  v_cur date := public.week_of(p_tz);
begin
  if p_day is null then return v_today; end if;
  if p_day > v_today then raise exception 'That Day hasn''t happened yet.'; end if;
  if p_day >= public.log_from(p_tz) then return p_day; end if;
  if p_day >= v_cur - 7 then
    raise exception 'Proof for the week of % closed at 11:59 pm on Monday (Clause 14).', to_char(v_cur - 7, 'FMDD Mon');
  end if;
  raise exception 'You can only log a Day from this week.';
end $$;

-- When the activity was done. Today: the app's clock, as always. An earlier Day: the finish
-- time the member gives, on that Day in their own time zone.
create or replace function public.log_done_at(p_tz text, p_day date, p_time time) returns timestamptz
language plpgsql stable set search_path = public as $$
declare v_at timestamptz;
begin
  if p_day = (public.app_now() at time zone p_tz)::date then return public.app_now(); end if;
  if p_time is null then raise exception 'Say what time you finished.'; end if;
  v_at := (p_day + p_time) at time zone p_tz;
  if v_at > public.app_now() then raise exception 'That time hasn''t happened yet.'; end if;
  return v_at;
end $$;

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
-- Whole-week leave covers all 7; older leave booked by the day covers the days it overlaps.
create or replace function public.leave_days(p_user uuid, p_week date) returns int
language sql stable security definer set search_path = public as $$
  select least(7, coalesce(sum(greatest(0, (least(l.approved_until, p_week + 6) - greatest(l.start_date, p_week)) + 1)), 0))::int
  from public.leave_requests l
  where l.user_id = p_user and l.start_date <= p_week + 6 and l.approved_until >= p_week
$$;

-- The leave a member booked or activated that covers a week: 'annual', 'sick', 'unpaid', or null.
-- Whole-week leave covers the weeks up to approved_until. Older day-by-day leave covers a week
-- when it reaches the leave_min_days setting.
create or replace function public.stored_leave_kind(p_user uuid, p_week date) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select l.kind from public.leave_requests l
      where l.user_id = p_user and l.by_week and l.start_date <= p_week and l.approved_until >= p_week + 6
      order by l.created_at desc limit 1),
    (select l.kind from public.leave_requests l
      where l.user_id = p_user and not l.by_week and l.start_date <= p_week + 6 and l.approved_until >= p_week
        and (select coalesce(sum(greatest(0, (least(x.approved_until, p_week + 6) - greatest(x.start_date, p_week)) + 1)), 0)
             from public.leave_requests x
             where x.user_id = p_user and not x.by_week and x.start_date <= p_week + 6 and x.approved_until >= p_week)
            >= (select leave_min_days from public.settings where id = 1)
      order by (least(l.approved_until, p_week + 6) - greatest(l.start_date, p_week)) desc limit 1))
$$;

-- A week whose declaration deadline has passed with nothing declared and no leave booked
-- (and the member had joined before that deadline, and the week was not excused).
create or replace function public.undeclared(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select exists (
    select 1 from public.profiles p
    where p.id = p_user
      and p.joined_at < public.lock_at(p_week, p.timezone)
      and public.app_now() >= public.lock_at(p_week, p.timezone)
      and not exists (select 1 from public.goals g where g.user_id = p_user and g.week_start = p_week)
      and not exists (select 1 from public.week_rulings r where r.user_id = p_user and r.week_start = p_week)
      and public.stored_leave_kind(p_user, p_week) is null)
$$;

-- Automatic Unpaid Leave (Clause 20(b)): still nothing declared by the deadline of the week after
-- a missed one. It carries on, week after week, until the member declares goals again.
create or replace function public.auto_unpaid(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select p_week - 7 >= (select terms_start from public.settings where id = 1)
     and public.undeclared(p_user, p_week) and public.undeclared(p_user, p_week - 7)
$$;

-- What kind of leave a week is for a member, or null: 'annual', 'sick', 'unpaid' or 'auto_unpaid'.
create or replace function public.leave_kind(p_user uuid, p_week date) returns text
language sql stable security definer set search_path = public as $$
  select coalesce(public.stored_leave_kind(p_user, p_week),
                  case when public.auto_unpaid(p_user, p_week) then 'auto_unpaid' end)
$$;

-- A member is "on leave" for a week when any kind of leave covers it: no goals needed, no forfeit.
create or replace function public.on_leave(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select public.leave_kind(p_user, p_week) is not null
$$;

-- A Full Week (Appendix 1(f)): at least the minimum declared, all done, and not a leave week.
create or replace function public.full_week(p_user uuid, p_week date) returns boolean
language sql stable security definer set search_path = public as $$
  select (select coalesce(sum(g.target), 0) from public.goals g where g.user_id = p_user and g.week_start = p_week)
           >= (select min_goals from public.settings where id = 1)
     and public.week_complete(p_user, p_week)
     and public.stored_leave_kind(p_user, p_week) is null
$$;

-- The most recent Full Week in the 8 weeks before a week, or null.
create or replace function public.last_full_week(p_user uuid, p_before date) returns date
language sql stable security definer set search_path = public as $$
  select max(w.d) from (select distinct g.week_start as d from public.goals g
                        where g.user_id = p_user and g.week_start < p_before and g.week_start >= p_before - 56) w
  where public.full_week(p_user, w.d)
$$;

-- The late declaration fee if a member declared now for their current week (Clause 17(b)).
create or replace function public.late_fee_now(p_user uuid) returns numeric
language sql stable security definer set search_path = public as $$
  select case
    when public.app_now() < public.lock_at(public.week_of(p.timezone), p.timezone) then 0
    when public.app_now() < public.lock_at(public.week_of(p.timezone), p.timezone) + interval '24 hours' then s.late_fee_24
    when public.app_now() < public.lock_at(public.week_of(p.timezone), p.timezone) + interval '72 hours' then s.late_fee_72
    else s.late_fee_after end
  from public.profiles p, public.settings s where p.id = p_user and s.id = 1
$$;

-- Who may approve a swap or a double-up (Clauses 12 and 15(a)), at this moment: the President or
-- VP at any time; the Attorney General once 24 hours have passed with no answer; the Treasurer
-- 24 hours after that. An officer who is missing (or is the member asking) is skipped.
create or replace function public.can_approve(p_officer uuid, p_member uuid, p_asked timestamptz) returns boolean
language plpgsql stable security definer set search_path = public as $$
declare
  o public.profiles; v_ag timestamptz; v_tr timestamptz;
begin
  select * into o from public.profiles where id = p_officer;
  if o.id is null or not o.active or o.id = p_member then return false; end if;
  v_ag := p_asked + case when exists (select 1 from public.profiles where is_admin and active and id <> p_member)
                         then interval '24 hours' else interval '0' end;
  v_tr := v_ag + case when exists (select 1 from public.profiles where is_attorney and active and id <> p_member)
                      then interval '24 hours' else interval '0' end;
  return o.is_admin
      or (o.is_attorney and public.app_now() >= v_ag)
      or (o.is_treasurer and public.app_now() >= v_tr);
end $$;

-- Note a change to a member's record, for everyone to see (Clause 14).
create or replace function public.note_change(p_user uuid, p_week date, p_what text, p_reason text, p_by uuid) returns void
language sql security definer set search_path = public as $$
  insert into public.record_changes (user_id, week_start, what, reason, changed_by, created_at)
  values (p_user, p_week, left(p_what, 500), left(p_reason, 500), p_by, public.app_now())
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

-- Goals carry over (repeating the last Full Week, Clause 17(b)): when a member's week starts with
-- nothing declared, the goals of their most recent Full Week (up to 8 weeks back) are copied in.
-- The member can still change them until the Monday lock. Nothing is copied when the week is
-- already booked as leave, or when the member did nothing at all last week (no sessions and no
-- leave): then they declare themselves, or the late fees, check-ins and automatic Unpaid Leave
-- apply. Runs whenever the app asks for the state of the week.
create or replace function public.roll_goals() returns void
language plpgsql security definer set search_path = public as $$
begin
  perform pg_advisory_xact_lock(hashtext('accountability-bros roll_goals'));
  insert into public.goals (user_id, week_start, activity, category, target, position, created_at, carried, generic, doubles)
  select p.id, w.wk, g.activity, g.category, g.target, g.position, public.app_now(), true, g.generic, g.doubles
  from public.profiles p
  cross join lateral (select public.week_of(p.timezone) as wk) w
  cross join lateral (select public.last_full_week(p.id, w.wk) as src) src
  join public.goals g on g.user_id = p.id and g.week_start = src.src
  where p.active
    and not exists (select 1 from public.goals g3 where g3.user_id = p.id and g3.week_start = w.wk)
    and public.stored_leave_kind(p.id, w.wk) is null
    and (public.stored_leave_kind(p.id, w.wk - 7) is not null
         or exists (select 1 from public.logs l where l.user_id = p.id and l.week_start = w.wk - 7));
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
      'is_ombudsman', p.is_ombudsman, 'is_attorney', p.is_attorney, 'is_treasurer', p.is_treasurer),
    'settings', jsonb_build_object('group_name', s.group_name, 'min_goals', s.min_goals,
      'min_physical_minutes', s.min_physical_minutes, 'forfeit_amount', s.forfeit_amount, 'weekly_cap', s.weekly_cap,
      'late_fee_24', s.late_fee_24, 'late_fee_72', s.late_fee_72, 'late_fee_after', s.late_fee_after,
      'late_proof_fee', s.late_proof_fee, 'reused_proof_fee', s.reused_proof_fee, 'activation_fee', s.activation_fee,
      'annual_leave_weeks', s.annual_leave_weeks,
      'forfeit_due_days', s.forfeit_due_days, 'dispute_fee', s.dispute_fee),
    'leave_kind', public.leave_kind(p.id, v_week),
    -- Missed Monday: the deadline has passed with nothing declared and no leave (Clause 17(b)).
    'missed', v_until is null and v_now >= v_lock and p.joined_at < v_lock
              and not exists (select 1 from public.goals g where g.user_id = p.id and g.week_start = v_week)
              and not public.on_leave(p.id, v_week),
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
  v_late boolean; v_full date;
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
           'generic', g.generic, 'doubles', g.doubles,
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

  -- Missed Monday: this week's deadline has passed with nothing declared and no leave.
  v_late := v_week = v_cur and public.app_now() >= v_lock and public.edit_until(t.id, v_week) is null
            and v_goals = '[]'::jsonb and not public.on_leave(t.id, v_week)
            and t.joined_at < v_lock;
  v_full := public.last_full_week(t.id, v_week);

  return jsonb_build_object(
    'user_id', t.id, 'nickname', t.nickname, 'title', t.title, 'timezone', t.timezone, 'avatar_path', t.avatar_path,
    'week_start', v_week, 'current_week', v_cur, 'lock_at', v_lock,
    'editable', public.edit_until(t.id, v_week) is not null, 'edit_until', public.edit_until(t.id, v_week),
    'goals', v_goals, 'reason', v_reason, 'history', v_hist,
    'leave_days', public.leave_days(t.id, v_week), 'on_leave', public.on_leave(t.id, v_week),
    'leave_kind', public.leave_kind(t.id, v_week),
    'carried', exists (select 1 from public.goals g where g.user_id = t.id and g.week_start = v_week and g.carried),
    'late', case when v_late then jsonb_build_object(
        'fee', public.late_fee_now(t.id),
        'fee_24_until', v_lock + interval '24 hours', 'fee_72_until', v_lock + interval '72 hours',
        'can_activate', public.app_now() < v_lock + interval '72 hours',
        'activation_total', public.late_fee_now(t.id) + (select activation_fee from public.settings where id = 1)) end,
    -- Activities that already count today, and second sessions approved for today (Clause 15(a)).
    'counted_today', (select coalesce(jsonb_agg(lower(coalesce(case when g.generic then l.activity end, g.activity))), '[]'::jsonb)
                      from public.logs l join public.goals g on g.id = l.goal_id
                      where l.user_id = t.id and not l.extra and v_week = v_cur
                        and l.local_day = (public.app_now() at time zone t.timezone)::date),
    'doubles_ok', (select coalesce(jsonb_agg(lower(r.from_activity)), '[]'::jsonb) from public.approval_requests r
                   where r.user_id = t.id and r.kind = 'double' and r.status = 'approved' and r.used_log is null
                     and r.day = (public.app_now() at time zone t.timezone)::date),
    -- The same for every Day of the week shown, for logging an earlier Day: { "2026-12-05": ["ride"] }.
    'counted_days', (select coalesce(jsonb_object_agg(x.d, x.a), '{}'::jsonb) from (
                       select l.local_day::text as d, jsonb_agg(lower(coalesce(case when g.generic then l.activity end, g.activity))) as a
                       from public.logs l join public.goals g on g.id = l.goal_id
                       where l.user_id = t.id and not l.extra and l.week_start = v_week group by l.local_day) x),
    'doubles_days', (select coalesce(jsonb_object_agg(x.d, x.a), '{}'::jsonb) from (
                       select r.day::text as d, jsonb_agg(lower(r.from_activity)) as a from public.approval_requests r
                       where r.user_id = t.id and r.kind = 'double' and r.status = 'approved' and r.used_log is null
                         and r.day between v_week and v_week + 6 group by r.day) x),
    -- The Days this member can log right now: from log_from to today (Clause 14).
    'today', (public.app_now() at time zone t.timezone)::date, 'log_from', public.log_from(t.timezone), 'now', public.app_now(),
    'last_full_week', v_full,
    'last_full_goals', case when v_full is null then '[]'::jsonb else
        (select coalesce(jsonb_agg(jsonb_build_object('activity', g.activity, 'category', g.category, 'target', g.target,
                  'generic', g.generic, 'doubles', g.doubles) order by g.position, g.created_at), '[]'::jsonb)
         from public.goals g where g.user_id = t.id and g.week_start = v_full) end);
end $$;

-- Replace a member's goals for a week. Members can do this for the current week until the
-- Monday lock (or for 24 hours after joining mid-week), and for next week at any time.
-- Missed the lock with nothing declared? They can still declare this week, and the late
-- declaration fee goes in the Kitty by the app's timestamp (Clause 17(b)): $10 within 24 hours,
-- $20 within 72 hours, $50 after that. Double sessions only count if declared on time.
-- The Executive (admins) can change another member's goals at any time, but only to fix a
-- technical fault: the reason is required and everyone sees it on that member's record (Clause 14).
drop function if exists public.save_goals(date, jsonb, text, uuid);
create or replace function public.save_goals(p_week date, p_goals jsonb, p_reason text default null, p_user uuid default null,
  p_fix_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles; s public.settings;
  v_cur date; v_item jsonb; v_id uuid; v_activity text; v_category text; v_target int; v_done int;
  v_generic boolean; v_doubles boolean;
  v_total int := 0; v_pos int := 0; v_keep uuid[] := '{}';
  v_reason text := nullif(btrim(coalesce(p_reason, '')), '');
  v_fix text := nullif(btrim(coalesce(p_fix_reason, '')), '');
  v_override boolean := false; v_late boolean := false; v_fee numeric; v_before text; v_after text; r record;
begin
  if p_user is not null and p_user <> m.id then
    if not m.is_admin then raise exception 'Only the Executive can change another member''s goals.'; end if;
    select * into t from public.profiles where id = p_user;
    if t.id is null then raise exception 'Member not found.'; end if;
    if v_fix is null or length(v_fix) < 5 then
      raise exception 'Say what technical fault this fixes. Everyone will see it on their record.';
    end if;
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
      if p_week = v_cur and public.app_now() >= public.lock_at(v_cur, t.timezone)
         and t.joined_at < public.lock_at(v_cur, t.timezone)
         and not exists (select 1 from public.goals where user_id = t.id and week_start = v_cur) then
        if public.auto_unpaid(t.id, v_cur) then
          raise exception 'You are on Unpaid Leave this week. Set next week''s goals to come back.';
        end if;
        if public.on_leave(t.id, v_cur) then
          raise exception 'You are on leave this week, so there is nothing to declare.';
        end if;
        v_late := true;
      else
        raise exception 'This week''s goals locked on Monday at 11:59 pm.';
      end if;
    end if;
  end if;

  if p_goals is null or jsonb_typeof(p_goals) <> 'array' then raise exception 'Goals are missing.'; end if;
  if jsonb_array_length(p_goals) > 12 then raise exception 'That is too many separate goals (12 at most).'; end if;
  if v_late and jsonb_array_length(p_goals) = 0 then raise exception 'Add at least one goal.'; end if;

  select string_agg(g.activity || case when g.generic then ' (general)' else '' end || ' x' || g.target, ', '
                    order by g.position, g.created_at) into v_before
    from public.goals g where g.user_id = t.id and g.week_start = p_week;

  for v_item in select * from jsonb_array_elements(p_goals) loop
    v_activity := btrim(coalesce(v_item->>'activity', ''));
    v_category := coalesce(v_item->>'category', 'physical');
    v_target := coalesce((v_item->>'target')::int, 0);
    v_generic := coalesce((v_item->>'generic')::boolean, false);
    v_doubles := coalesce((v_item->>'doubles')::boolean, false) and not v_late;
    v_id := nullif(v_item->>'id', '')::uuid;
    if length(v_activity) < 1 or length(v_activity) > 40 then
      raise exception 'Give each goal a name (up to 40 characters).';
    end if;
    if v_category not in ('physical', 'lifestyle', 'recovery') then raise exception 'Unknown goal type.'; end if;
    if v_target < 1 or v_target > 14 then raise exception 'Each goal needs a count between 1 and 14.'; end if;
    v_total := v_total + v_target;
    if v_id is not null then
      update public.goals set activity = v_activity, category = v_category, target = v_target, position = v_pos, carried = false,
          generic = v_generic,
          -- An admin fixing a fault keeps the double sessions that were declared on time.
          doubles = case when v_override then doubles else v_doubles end
        where id = v_id and user_id = t.id and week_start = p_week;
      if not found then raise exception 'One of those goals no longer exists. Reload and try again.'; end if;
      select count(*) into v_done from public.logs where goal_id = v_id;
      if v_done > v_target then
        raise exception '"%" already has % logged, so it cannot go below that.', v_activity, v_done;
      end if;
    else
      insert into public.goals (user_id, week_start, activity, category, target, position, created_at, generic, doubles)
        values (t.id, p_week, v_activity, v_category, v_target, v_pos, public.app_now(), v_generic, v_doubles and not v_override)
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
    update public.approval_requests set goal_id = null where goal_id = r.id;
    delete from public.goals where id = r.id;
  end loop;

  if not v_override then
    if v_reason is null then
      delete from public.week_notes where user_id = t.id and week_start = p_week;
    else
      insert into public.week_notes (user_id, week_start, reason) values (t.id, p_week, v_reason)
        on conflict (user_id, week_start) do update set reason = excluded.reason;
    end if;
  end if;

  if v_override then
    select string_agg(g.activity || case when g.generic then ' (general)' else '' end || ' x' || g.target, ', '
                      order by g.position, g.created_at) into v_after
      from public.goals g where g.user_id = t.id and g.week_start = p_week;
    perform public.note_change(t.id, p_week,
      'Goals for the week of ' || to_char(p_week, 'FMDD Mon') || ' changed from ' || coalesce(v_before, 'nothing')
        || ' to ' || coalesce(v_after, 'nothing'), v_fix, m.id);
  end if;

  if v_late then
    v_fee := public.late_fee_now(t.id);
    if v_fee > 0 then
      insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_by, created_at)
      values (t.id, 'late_declaration', p_week, v_fee,
              'Late declaration, made ' || to_char(public.app_now() at time zone t.timezone, 'Dy FMHH12:MI am'), 'owed',
              (public.app_now() at time zone t.timezone)::date + s.forfeit_due_days, null, public.app_now());
    end if;
  end if;

  return public.get_week(p_week, t.id);
end $$;

-- Missed Monday, no fee: repeat every goal of the most recent Full Week, unchanged (Clause 17(b)).
-- If they are not all done, the week's forfeit covers it (the cap is $50 either way).
create or replace function public.repeat_full_week() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_cur date := public.week_of(m.timezone); v_src date;
begin
  if exists (select 1 from public.goals where user_id = m.id and week_start = v_cur) then
    raise exception 'You already have goals this week.';
  end if;
  if public.auto_unpaid(m.id, v_cur) then
    raise exception 'You are on Unpaid Leave this week. Set next week''s goals to come back.';
  end if;
  if public.on_leave(m.id, v_cur) then raise exception 'You are on leave this week, so there is nothing to declare.'; end if;
  v_src := public.last_full_week(m.id, v_cur);
  if v_src is null then raise exception 'You have no Full Week in the last 8 weeks to repeat.'; end if;
  insert into public.goals (user_id, week_start, activity, category, target, position, created_at, generic, doubles)
  select m.id, v_cur, g.activity, g.category, g.target, g.position, public.app_now(), g.generic,
         g.doubles and public.app_now() < public.lock_at(v_cur, m.timezone)
  from public.goals g where g.user_id = m.id and g.week_start = v_src;
  return public.get_week(v_cur, m.id);
end $$;

-- Missed Monday: take the week as Unpaid Leave instead, up to 72 hours late, for the late fee
-- that applies now plus the activation fee (Clause 20(a)): $30 within 24 hours, $40 within 72.
create or replace function public.activate_unpaid() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_cur date := public.week_of(m.timezone); v_lock timestamptz; v_fee numeric; v_entry uuid;
begin
  select * into s from public.settings where id = 1;
  v_lock := public.lock_at(v_cur, m.timezone);
  if public.app_now() < v_lock then
    raise exception 'The deadline has not passed yet. Set your goals, or book leave.';
  end if;
  if public.app_now() >= v_lock + interval '72 hours' then
    raise exception 'Unpaid Leave can only be activated within 72 hours of the deadline.';
  end if;
  if exists (select 1 from public.goals where user_id = m.id and week_start = v_cur) then
    raise exception 'You have already declared goals this week.';
  end if;
  if public.on_leave(m.id, v_cur) then raise exception 'You are already on leave this week.'; end if;
  v_fee := public.late_fee_now(m.id) + s.activation_fee;
  insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_at)
  values (m.id, 'activation', v_cur, v_fee, 'Unpaid Leave activated after a missed Monday', 'owed',
          (public.app_now() at time zone m.timezone)::date + s.forfeit_due_days, public.app_now())
  returning id into v_entry;
  insert into public.leave_requests (user_id, kind, by_week, source, start_date, end_date, approved_until, status, note, fee_entry, created_at)
  values (m.id, 'unpaid', true, 'activated', v_cur, v_cur + 6, v_cur + 6, 'approved', '', v_entry, public.app_now());
  return public.get_week(v_cur, m.id);
end $$;

-- Who still has to declare this week, for the Ombudsman's check-ins (Clause 20(a)), and who is on
-- automatic Unpaid Leave. For the Ombudsman, the Attorney General and the Executive.
create or replace function public.get_checkins() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
begin
  if not (m.is_ombudsman or m.is_attorney or m.is_admin) then raise exception 'Only the Ombudsman can see check-ins.'; end if;
  return jsonb_build_object(
    'late', (select coalesce(jsonb_agg(jsonb_build_object(
               'id', p.id, 'nickname', p.nickname, 'week_start', w.wk, 'deadline', public.lock_at(w.wk, p.timezone),
               'fee', public.late_fee_now(p.id),
               'next_at', case when public.app_now() < public.lock_at(w.wk, p.timezone) + interval '24 hours'
                                 then public.lock_at(w.wk, p.timezone) + interval '24 hours'
                               when public.app_now() < public.lock_at(w.wk, p.timezone) + interval '72 hours'
                                 then public.lock_at(w.wk, p.timezone) + interval '72 hours' end)
               order by p.nickname), '[]'::jsonb)
             from public.profiles p cross join lateral (select public.week_of(p.timezone) as wk) w
             where p.active and public.undeclared(p.id, w.wk) and not public.auto_unpaid(p.id, w.wk)),
    'auto_unpaid', (select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', p.nickname,
               'since', (select min(w.wk - 7 * i) from generate_series(0, 51) i
                         where not exists (select 1 from generate_series(0, i) j where not public.auto_unpaid(p.id, w.wk - 7 * j))))
               order by p.nickname), '[]'::jsonb)
             from public.profiles p cross join lateral (select public.week_of(p.timezone) as wk) w
             where p.active and public.auto_unpaid(p.id, w.wk)));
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

-- The $10 late proof fee for an entry logged more than 24 hours after the activity (Clause 17(c)).
-- It goes in the Kitty straight away, like a late declaration fee, and within the weekly cap
-- together with that fee (Clause 17(e)). Weeks before the Terms took effect have no such fee.
-- Returns the amount charged (less than $10, or nothing, once the cap is reached).
create or replace function public.charge_late_proof(p_log public.logs, p_tz text, p_what text) returns numeric
language plpgsql security definer set search_path = public as $$
declare s public.settings; v_charged numeric; v_fee numeric;
begin
  select * into s from public.settings where id = 1;
  if p_log.week_start < s.terms_start then return 0; end if;
  select coalesce(sum(amount), 0) into v_charged from public.ledger
    where user_id = p_log.user_id and week_start = p_log.week_start and kind in ('late_declaration', 'late_proof')
      and status not in ('waived', 'refunded');
  v_fee := least(s.late_proof_fee, greatest(0, s.weekly_cap - v_charged));
  if v_fee <= 0 then return 0; end if;
  insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_by, created_at, log_id)
  values (p_log.user_id, 'late_proof', p_log.week_start, v_fee,
          left('Late proof: ' || p_what || ' on ' || to_char(p_log.done_at at time zone p_tz, 'Dy FMDD Mon')
               || ', logged ' || to_char(p_log.logged_at at time zone p_tz, 'Dy FMDD Mon FMHH12:MI am'), 140),
          'owed', (public.app_now() at time zone p_tz)::date + s.forfeit_due_days, null, public.app_now(), p_log.id);
  return v_fee;
end $$;

-- Record one completed activity. It counts for the Day it was done (Clause 14): today by default,
-- or an earlier Day of this Week, or of last Week until End of Day Monday (see log_day). For an
-- earlier Day the member gives the time they finished; logged more than 24 hours after that, it
-- is late proof and the $10 fee goes in the Kitty (Clause 17(c)). The logging time is always the
-- server's, and the entry cannot be edited afterwards.
-- For a general goal (e.g. "Cardio") the member says what they actually did, so different
-- activities each count, even on the same Day.
-- Clause 15(a): only one session of the same activity counts on the same Day, unless double
-- sessions were declared on Monday or the Executive approved this one first. Otherwise the
-- second session is kept as an extra, so it is on the record but not in the tally.
drop function if exists public.log_activity(uuid, int, text);
drop function if exists public.log_activity(uuid, int, text, text);
drop function if exists public.log_activity(uuid, int, text, text, text);
create or replace function public.log_activity(p_goal_id uuid, p_duration int, p_photo_path text, p_note text default '',
  p_activity text default null, p_day date default null, p_time time default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; g public.goals; v_log public.logs;
  v_week date; v_done int; v_day date; v_at timestamptz; v_short boolean; v_same int; v_req uuid;
  v_week_done int; v_week_total int; v_was_complete boolean;
  v_did text; v_label text; v_extra boolean := false; v_ok_double boolean := false;
  v_late boolean; v_fee numeric := 0;
begin
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  v_day := public.log_day(m.timezone, p_day);
  v_week := date_trunc('week', v_day)::date;
  select * into g from public.goals where id = p_goal_id and user_id = m.id for update;
  if g.id is null then raise exception 'That goal was not found.'; end if;
  if g.week_start <> v_week then
    if v_week = public.week_of(m.timezone) then raise exception 'That goal is not from this week.'; end if;
    raise exception 'That goal is not from the week of %.', to_char(v_week, 'FMDD Mon');
  end if;
  select count(*) into v_done from public.logs where goal_id = g.id;
  if v_done >= g.target then
    raise exception 'You have already done all % of "%" %.', g.target, g.activity,
      case when v_week = public.week_of(m.timezone) then 'this week' else 'that week' end;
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
  if g.generic then
    v_did := btrim(coalesce(p_activity, ''));
    if length(v_did) < 1 or length(v_did) > 40 then raise exception 'Say what you did for "%".', g.activity; end if;
    v_label := case when lower(v_did) = lower(g.activity) then g.activity else v_did || ' (' || g.activity || ')' end;
  else
    v_did := g.activity;
    v_label := g.activity;
  end if;

  v_at := public.log_done_at(m.timezone, v_day, p_time);
  v_late := public.app_now() > v_at + interval '24 hours';
  v_was_complete := public.week_complete(m.id, v_week);
  v_short := g.category = 'physical' and p_duration <= s.min_physical_minutes;
  -- Sessions of the same activity that already count on that Day.
  select count(*) into v_same
    from public.logs l left join public.goals g2 on g2.id = l.goal_id
    where l.user_id = m.id and l.local_day = v_day and not l.extra
      and lower(coalesce(case when g2.generic then l.activity end, g2.activity)) = lower(v_did);

  if v_same > 0 then
    if g.doubles and v_same = 1 then
      v_ok_double := true;
    else
      select r.id into v_req from public.approval_requests r
        where r.user_id = m.id and r.kind = 'double' and r.status = 'approved' and r.day = v_day
          and r.used_log is null and lower(r.from_activity) = lower(v_did)
        order by r.decided_at limit 1;
      if v_req is not null then v_ok_double := true; else v_extra := true; end if;
    end if;
  end if;

  if v_extra then
    -- Kept on the record, not in the tally, so no late proof fee either.
    insert into public.logs (user_id, goal_id, extra, activity, category, week_start, local_day, done_at, duration_min, photo_path,
                             flag_short, flag_same_day, late_proof, logged_at, note)
      values (m.id, null, true, v_did, g.category, v_week, v_day, v_at, p_duration, p_photo_path,
              false, true, false, public.app_now(), left(btrim(coalesce(p_note, '')), 500))
      returning * into v_log;
  else
    insert into public.logs (user_id, goal_id, activity, week_start, local_day, done_at, duration_min, photo_path,
                             flag_short, flag_same_day, late_proof, logged_at, note)
      values (m.id, g.id, case when g.generic then v_did end, v_week, v_day, v_at, p_duration, p_photo_path, v_short, false,
              v_late, public.app_now(), left(btrim(coalesce(p_note, '')), 500))
      returning * into v_log;
    if v_req is not null then update public.approval_requests set used_log = v_log.id where id = v_req; end if;
    if v_late then v_fee := public.charge_late_proof(v_log, m.timezone, v_label); end if;
  end if;

  select coalesce(sum(target), 0) into v_week_total from public.goals where user_id = m.id and week_start = v_week;
  select count(*) into v_week_done from public.logs where user_id = m.id and week_start = v_week and not extra;

  return jsonb_build_object(
    'id', v_log.id, 'logged_at', v_log.logged_at, 'done_at', v_log.done_at, 'local_day', v_log.local_day,
    'week_start', v_week, 'duration_min', v_log.duration_min,
    'flag_short', v_short and not v_extra, 'flag_same_day', v_extra, 'extra', v_extra, 'double_ok', v_ok_double,
    'late_proof', v_late and not v_extra, 'late_fee', v_fee,
    'logged_later', (v_log.logged_at at time zone m.timezone)::date > v_day,
    'avatar_path', m.avatar_path,
    'activity', case when v_extra then v_did else v_label end, 'category', g.category, 'nickname', m.nickname, 'timezone', m.timezone,
    'done', v_week_done, 'total', v_week_total,
    'goal_done', (select count(*) from public.logs where goal_id = g.id), 'goal_target', g.target,
    'group_name', s.group_name, 'min_physical_minutes', s.min_physical_minutes,
    'late_proof_fee', s.late_proof_fee, 'weekly_cap', s.weekly_cap)
    || public.log_rank(m.id, public.week_complete(m.id, v_week) and not v_was_complete);
end $$;

-- Record an extra session: something done that is not one of the member's goals, on today or an
-- earlier Day, as for log_activity. Same proof rules as any session. It never changes the weekly
-- tally, so it never carries a late proof fee.
drop function if exists public.log_extra(text, text, int, text);
drop function if exists public.log_extra(text, text, int, text, text);
create or replace function public.log_extra(p_activity text, p_category text, p_duration int, p_photo_path text, p_note text default '',
  p_day date default null, p_time time default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_log public.logs;
  v_activity text := btrim(coalesce(p_activity, ''));
  v_category text := coalesce(p_category, 'physical');
  v_week date; v_day date; v_at timestamptz; v_week_done int; v_week_total int;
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
  v_day := public.log_day(m.timezone, p_day);
  v_week := date_trunc('week', v_day)::date;
  v_at := public.log_done_at(m.timezone, v_day, p_time);
  insert into public.logs (user_id, goal_id, extra, activity, category, week_start, local_day, done_at, duration_min, photo_path,
                           flag_short, flag_same_day, logged_at, note)
    values (m.id, null, true, v_activity, v_category, v_week, v_day, v_at, p_duration, p_photo_path,
            false, false, public.app_now(), left(btrim(coalesce(p_note, '')), 500))
    returning * into v_log;
  select coalesce(sum(target), 0) into v_week_total from public.goals where user_id = m.id and week_start = v_week;
  select count(*) into v_week_done from public.logs where user_id = m.id and week_start = v_week and not extra;
  return jsonb_build_object(
    'id', v_log.id, 'logged_at', v_log.logged_at, 'done_at', v_log.done_at, 'local_day', v_log.local_day,
    'week_start', v_week, 'duration_min', v_log.duration_min,
    'flag_short', false, 'flag_same_day', false, 'extra', true, 'late_proof', false, 'late_fee', 0,
    'logged_later', (v_log.logged_at at time zone m.timezone)::date > v_day,
    'avatar_path', m.avatar_path,
    'activity', v_activity, 'category', v_category, 'nickname', m.nickname, 'timezone', m.timezone,
    'done', v_week_done, 'total', v_week_total,
    'group_name', s.group_name, 'min_physical_minutes', s.min_physical_minutes)
    || public.log_rank(m.id, false);
end $$;

-- The Executive can clear the late proof fee from one entry, for example when a fault in the app
-- made it late. Never their own. The reason is required and shown on the member's record
-- (Clause 14); the fee is waived, or refunded if it was already paid.
create or replace function public.clear_late_proof(p_log_id uuid, p_reason text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.logs; t public.profiles; v_reason text := btrim(coalesce(p_reason, '')); v_what text;
begin
  if not m.is_admin then raise exception 'Only the Executive can clear a late proof fee.'; end if;
  select * into l from public.logs where id = p_log_id for update;
  if l.id is null then raise exception 'That entry was not found.'; end if;
  if l.user_id = m.id then raise exception 'Another member of the Executive has to clear your own fee.'; end if;
  if not l.late_proof then raise exception 'That entry is not marked as late proof.'; end if;
  if length(v_reason) < 5 then
    raise exception 'Say why the fee is being cleared. Everyone will see it on their record.';
  end if;
  select * into t from public.profiles where id = l.user_id;
  select coalesce(case when g.generic then l.activity end, g.activity, l.activity) into v_what
    from public.logs x left join public.goals g on g.id = x.goal_id where x.id = l.id;
  update public.logs set late_proof = false where id = l.id;
  update public.ledger set status = case when status = 'paid' then 'refunded' else 'waived' end,
      note = left(note || ' (cleared by the Executive)', 140)
    where log_id = l.id and kind = 'late_proof' and status in ('owed', 'paid');
  perform public.note_change(l.user_id, l.week_start,
    'Late proof fee cleared: ' || coalesce(v_what, 'a session') || ' on '
      || to_char(coalesce(l.done_at, l.logged_at) at time zone t.timezone, 'Dy FMDD Mon')
      || ', logged ' || to_char(l.logged_at at time zone t.timezone, 'Dy FMDD Mon FMHH12:MI am'), v_reason, m.id);
  return jsonb_build_object('ok', true);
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
-- After that only the Executive can remove it, never their own, and only to fix a technical
-- fault or carry out a ruling: the reason is required and shown on the member's record (Clause 14).
drop function if exists public.undo_log(uuid);
create or replace function public.undo_log(p_log_id uuid, p_reason text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.logs; v_reason text := btrim(coalesce(p_reason, '')); v_what text; t public.profiles;
begin
  select * into l from public.logs where id = p_log_id;
  if l.id is null then raise exception 'That entry was not found.'; end if;
  if l.user_id = m.id then
    if public.app_now() > l.logged_at + interval '15 minutes' then
      raise exception 'Entries can only be undone within 15 minutes. Ask the Executive.';
    end if;
  else
    if not m.is_admin then raise exception 'Only the Executive can remove another member''s entry.'; end if;
    if length(v_reason) < 5 then
      raise exception 'Say why this entry is being removed. Everyone will see it on their record.';
    end if;
    select * into t from public.profiles where id = l.user_id;
    select coalesce(case when g.generic then l.activity end, g.activity, l.activity) into v_what
      from public.logs x left join public.goals g on g.id = x.goal_id where x.id = l.id;
    perform public.note_change(l.user_id, l.week_start,
      'Removed ' || coalesce(v_what, 'a session') || case when l.extra then ' (extra)' else '' end || ', ' || l.duration_min || ' min, '
        || case when l.done_at is not null and (l.done_at at time zone t.timezone)::date <> (l.logged_at at time zone t.timezone)::date
                then 'done ' || to_char(l.done_at at time zone t.timezone, 'Dy FMDD Mon') || ', ' else '' end
        || 'logged ' || to_char(l.logged_at at time zone t.timezone, 'Dy FMDD Mon FMHH12:MI am'), v_reason, m.id);
  end if;
  -- A late proof fee goes with the entry: taken off when the member undoes it straight away,
  -- otherwise waived (or refunded if it was already paid).
  if l.user_id = m.id then delete from public.ledger where log_id = l.id and status = 'owed'; end if;
  update public.ledger set status = case when status = 'paid' then 'refunded' else 'waived' end,
      note = left(note || ' (entry removed)', 140)
    where log_id = l.id and status in ('owed', 'paid');
  update public.approval_requests set used_log = null where used_log = l.id;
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
        'on_leave', public.on_leave(p.id, w.wk), 'leave_kind', public.leave_kind(p.id, w.wk),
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
           'id', l.id,
           'activity', case when g.generic and l.activity is not null and lower(l.activity) <> lower(g.activity)
                            then l.activity || ' (' || g.activity || ')' else coalesce(g.activity, l.activity) end,
           'category', coalesce(g.category, l.category),
           'extra', l.extra, 'duration_min', l.duration_min,
           'logged_at', l.logged_at, 'photo_path', l.photo_path,
           -- The Day it was done, which is what it counts for (Clause 14), and whether it was logged on a later day.
           'done_at', coalesce(l.done_at, l.logged_at), 'local_day', l.local_day,
           'logged_later', (l.logged_at at time zone (v_base->>'timezone'))::date > l.local_day,
           'late_proof', l.late_proof,
           'late_fee', (select sum(e.amount) from public.ledger e where e.log_id = l.id and e.kind = 'late_proof' and e.status in ('owed', 'paid')),
           'can_clear_fee', m.is_admin and l.user_id <> m.id and l.late_proof,
           -- The tally as it stood when this entry was logged, as on its stamp.
           'tally', (select count(*) from public.logs l2 where l2.user_id = l.user_id and l2.week_start = l.week_start
                       and l2.logged_at <= l.logged_at and not l2.extra),
           'flag_short', l.flag_short, 'flag_same_day', l.flag_same_day,
           'note', case when l.user_id = m.id then l.note else '' end,
           'dispute_until', public.dispute_deadline((l.logged_at at time zone m.timezone)::date, m.timezone),
           'can_undo', (l.user_id = m.id and public.app_now() <= l.logged_at + interval '15 minutes')
                       or (m.is_admin and l.user_id <> m.id))
           order by coalesce(l.done_at, l.logged_at), l.logged_at), '[]'::jsonb)
    into v_logs
    from public.logs l left join public.goals g on g.id = l.goal_id
    where l.user_id = v_user and l.week_start = v_week;
  return v_base || jsonb_build_object(
    'logs', v_logs,
    -- Approved swaps and double-ups that week: anyone can see them, and dispute them (Clause 12).
    'requests', (select coalesce(jsonb_agg(public.request_json(r, m.id) order by r.created_at), '[]'::jsonb)
                 from public.approval_requests r where r.user_id = v_user and r.week_start = v_week and r.status = 'approved'),
    -- Fixes to this member's record, newest first (Clause 14).
    'changes', (select coalesce(jsonb_agg(jsonb_build_object('id', c.id, 'week_start', c.week_start, 'what', c.what,
                  'reason', c.reason, 'by', (select nickname from public.profiles where id = c.changed_by), 'at', c.created_at)
                  order by c.created_at desc), '[]'::jsonb)
                from (select * from public.record_changes where user_id = v_user order by created_at desc limit 20) c),
    'rank', (public.rank_state(v_user)->>'rank')::int,
    'badges', (select coalesce(jsonb_agg(x), '[]'::jsonb) from jsonb_array_elements(public.badges_of(v_user)) x where (x->>'earned')::boolean),
    'style', case when v_user = m.id then public.stamp_style(v_user) end,
    'streak', public.streak(v_user),
    'is_me', v_user = m.id,
    'excused', exists (select 1 from public.week_rulings r where r.user_id = v_user and r.week_start = v_week));
end $$;

-- ----------------------------------------------------------------- kitty ---

-- The last moment to lodge a dispute about something that happened on a date: End of Day
-- Sunday of the following week, in the member's own time zone (Clause 23(b)).
create or replace function public.dispute_deadline(p_date date, p_tz text) returns timestamptz
language sql stable as $$
  select ((date_trunc('week', p_date)::date + 14)::timestamp at time zone public.safe_tz(p_tz))
$$;

-- What a member owes for a finished week (Clause 17 and Form 4A): the missed-goals forfeit, with
-- the late declaration and late proof fees already charged, all capped at $50 for the week; less
-- what was already charged. Nothing declared at all: the $50 late fee. Late proof fees are charged
-- when the entry is made (charge_late_proof), so they are counted here as already charged.
create or replace function public.week_charge(p_user uuid, p_week date) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  s public.settings; v_total int; v_complete boolean; v_charged numeric;
  v_base numeric; v_week numeric; v_amount numeric; v_text text;
begin
  select * into s from public.settings where id = 1;
  select coalesce(sum(target), 0) into v_total from public.goals where user_id = p_user and week_start = p_week;
  v_complete := public.week_complete(p_user, p_week);
  select coalesce(sum(amount), 0) into v_charged from public.ledger
    where user_id = p_user and week_start = p_week and kind in ('late_declaration', 'late_proof') and status not in ('waived', 'refunded');
  if p_week < s.terms_start then
    -- A week under the earlier rules: the forfeit was $5 x the Eligible Members that week.
    v_amount := case when v_complete then 0 else s.forfeit_per_member * greatest(public.eligible_count(p_week), 1) end;
    return jsonb_build_object('amount', v_amount, 'total', v_total, 'complete', v_complete, 'charged', 0,
      'text', 'Missed goals, under the rules before ' || to_char(s.terms_start, 'FMDD Mon') || ' ('
              || public.money_text(s.forfeit_per_member) || ' x ' || greatest(public.eligible_count(p_week), 1) || ' members)');
  end if;
  if v_total = 0 then
    v_base := s.late_fee_after;
    v_text := 'Nothing declared: late declaration fee';
  else
    v_base := case when v_complete then 0 else s.forfeit_amount end;
    v_text := 'Missed goals ' || public.money_text(s.forfeit_amount);
  end if;
  v_week := least(s.weekly_cap, v_base + v_charged);
  v_amount := greatest(0, v_week - v_charged);
  if v_charged > 0 then v_text := v_text || ', less ' || public.money_text(v_charged) || ' already charged'; end if;
  if v_base + v_charged > s.weekly_cap then v_text := v_text || ' (capped at ' || public.money_text(s.weekly_cap) || ' a week)'; end if;
  return jsonb_build_object('amount', v_amount, 'text', v_text, 'total', v_total, 'complete', v_complete, 'charged', v_charged);
end $$;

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
           'dispute_until', public.dispute_deadline((e.created_at at time zone m.timezone)::date, m.timezone),
           -- A forfeit under dispute is not due until the dispute is decided (Clause 23(g)).
           'on_hold', exists (select 1 from public.disputes d where d.ledger_id = e.id
                              and d.status in ('open', 'mediation', 'agreed', 'decision')),
           'is_dispute_fee', exists (select 1 from public.disputes d where d.fee_entry = e.id),
           'dispute_id', (select d.id from public.disputes d where (d.ledger_id = e.id or d.fee_entry = e.id)
                            and d.status not in ('draft', 'advice') order by d.created_at desc limit 1))
           order by (e.status = 'owed') desc, e.created_at desc), '[]'::jsonb)
    into v_entries
    from public.ledger e join public.profiles p on p.id = e.user_id;

  if m.can_manage_kitty then
    -- Finished weeks (up to four back) where an eligible member owes something and nothing has
    -- been issued yet. Leave weeks (including automatic Unpaid Leave) and excused weeks are skipped.
    -- A week is finished once proof for it has closed: End of Day the Monday after (Clause 14).
    select coalesce(jsonb_agg(jsonb_build_object(
             'user_id', q.id, 'nickname', q.nickname, 'week_start', q.wk, 'total', q.total, 'done', q.done, 'is_mine', q.id = m.id,
             'amount', (q.c->>'amount')::numeric, 'why', q.c->>'text')
             order by q.wk desc, q.nickname), '[]'::jsonb)
      into v_misses
      from (
        select p.id, p.nickname, w.wk, public.week_charge(p.id, w.wk) as c,
          (select coalesce(sum(g.target), 0) from public.goals g where g.user_id = p.id and g.week_start = w.wk) as total,
          (select count(*) from public.logs l where l.user_id = p.id and l.week_start = w.wk and not l.extra) as done
        from public.profiles p
        cross join generate_series(1, 4) as i
        cross join lateral (select public.week_of(p.timezone) - 7 * i as wk) w
        where p.active and p.eligible
          and p.joined_at < public.lock_at(w.wk, p.timezone)
          and public.app_now() >= public.lock_at(w.wk + 7, p.timezone)
          and not exists (select 1 from public.ledger e where e.user_id = p.id and e.kind = 'forfeit' and e.week_start = w.wk)
          and not exists (select 1 from public.week_rulings r where r.user_id = p.id and r.week_start = w.wk)
          and not public.on_leave(p.id, w.wk)
      ) q
      where (q.c->>'amount')::numeric > 0;
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', p.nickname) order by p.nickname), '[]'::jsonb)
      into v_members from public.profiles p where p.active;
  end if;

  return jsonb_build_object(
    'in_kitty', v_in, 'owed', v_owed, 'eligible_count', v_elig,
    'forfeit_amount', s.forfeit_amount, 'weekly_cap', s.weekly_cap, 'late_fee_24', s.late_fee_24,
    'late_fee_72', s.late_fee_72, 'late_fee_after', s.late_fee_after, 'late_proof_fee', s.late_proof_fee,
    'reused_proof_fee', s.reused_proof_fee, 'forfeit_due_days', s.forfeit_due_days,
    'can_manage', m.can_manage_kitty, 'entries', v_entries, 'misses', v_misses, 'members', v_members);
end $$;

-- Issue the forfeit for a finished week, worked out by week_charge (Clause 17, Form 4A).
create or replace function public.issue_forfeit(p_user uuid, p_week date) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  t public.profiles; s public.settings; c jsonb;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  select * into t from public.profiles where id = p_user;
  if t.id is null then raise exception 'Member not found.'; end if;
  if p_week is null or extract(isodow from p_week) <> 1 then raise exception 'Weeks start on a Monday.'; end if;
  if p_week >= public.week_of(t.timezone) then raise exception 'That week has not finished yet.'; end if;
  if public.app_now() < public.lock_at(p_week + 7, t.timezone) then
    raise exception '% can still post proof for that week until 11:59 pm Monday (Clause 14). Issue it after that.', t.nickname;
  end if;
  if exists (select 1 from public.ledger where user_id = p_user and kind = 'forfeit' and week_start = p_week) then
    raise exception 'A forfeit for that week already exists.';
  end if;
  if public.on_leave(p_user, p_week) then raise exception '% was on leave that week.', t.nickname; end if;
  select * into s from public.settings where id = 1;
  c := public.week_charge(p_user, p_week);
  if (c->>'amount')::numeric <= 0 then raise exception 'There is nothing to issue for that week.'; end if;
  insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_by, created_at)
  values (p_user, 'forfeit', p_week, (c->>'amount')::numeric, left(c->>'text', 140), 'owed',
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

-- Other entries: a fee, a late proof fee or a reused-proof forfeit for a week, or anything else.
create or replace function public.add_entry(p_user uuid, p_kind text, p_amount numeric, p_note text default '', p_week date default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings;
begin
  if not m.can_manage_kitty then raise exception 'Only the Kitty managers can do that.'; end if;
  if not exists (select 1 from public.profiles where id = p_user) then raise exception 'Member not found.'; end if;
  if p_kind not in ('forfeit', 'fee', 'other', 'late_proof', 'reused_proof') then raise exception 'Unknown entry type.'; end if;
  if p_amount is null or p_amount <= 0 or p_amount > 10000 then raise exception 'Enter an amount above zero.'; end if;
  if p_kind in ('forfeit', 'late_proof', 'reused_proof') and p_week is null then raise exception 'Pick the week it is for.'; end if;
  if p_week is not null and extract(isodow from p_week) <> 1 then raise exception 'Weeks start on a Monday.'; end if;
  if p_kind = 'forfeit' and exists (select 1 from public.ledger where user_id = p_user and kind = 'forfeit' and week_start = p_week) then
    raise exception 'A forfeit for that week already exists.';
  end if;
  select * into s from public.settings where id = 1;
  insert into public.ledger (user_id, kind, week_start, amount, note, status, due_date, created_by, created_at)
  values (p_user, p_kind, p_week, round(p_amount, 2), left(btrim(coalesce(p_note, '')), 140), 'owed',
          (public.app_now() at time zone m.timezone)::date + s.forfeit_due_days, m.id, public.app_now());
  return public.get_kitty();
end $$;

-- No manager can mark their own entry as paid, or delete it. Paying a dispute's handling fee
-- makes the dispute valid, so it goes to the Ombudsman (Clause 23(f)).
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
  if e.status = 'refunded' then raise exception 'That fee was refunded after a dispute.'; end if;
  if p_paid then
    update public.ledger set status = 'paid', paid_at = public.app_now(), paid_marked_by = m.id where id = p_id;
    update public.disputes set status = 'mediation', valid_at = public.app_now(), updated_at = public.app_now()
      where fee_entry = p_id and status = 'fee';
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
  if exists (select 1 from public.disputes where fee_entry = p_id and status not in ('withdrawn', 'upheld', 'dismissed', 'resolved')) then
    raise exception 'That is the fee for a dispute that is still going.';
  end if;
  update public.leave_requests set fee_entry = null where fee_entry = p_id;
  delete from public.ledger where id = p_id;
  return public.get_kitty();
end $$;

-- ----------------------------------------------------------------- leave ---

-- Can Sick Leave starting now still cover this week (Clause 19(b))? Only if what is left could
-- still have been done in the days remaining, today included, counting one session of the same
-- activity a day (two if double sessions were declared). General goals can be met by different
-- activities on the same day, so they never stop it.
create or replace function public.sick_check(p_user uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  p public.profiles; v_cur date; v_today date; v_left int; r record;
begin
  select * into p from public.profiles where id = p_user;
  v_cur := public.week_of(p.timezone);
  v_today := (public.app_now() at time zone p.timezone)::date;
  v_left := (v_cur + 6) - v_today + 1;
  for r in
    select lower(g.activity) as a, min(g.activity) as name, sum(g.target - (select count(*) from public.logs l where l.goal_id = g.id))::int as remaining,
           bool_or(g.doubles) as doubles,
           (select count(*) from public.logs l left join public.goals g2 on g2.id = l.goal_id
             where l.user_id = p_user and l.local_day = v_today and not l.extra
               and lower(coalesce(case when g2.generic then l.activity end, g2.activity)) = lower(min(g.activity)))::int as today
    from public.goals g
    where g.user_id = p_user and g.week_start = v_cur and not g.generic
    group by lower(g.activity)
  loop
    if r.remaining > v_left * (case when r.doubles then 2 else 1 end) - r.today then
      return jsonb_build_object('ok', false, 'days_left', v_left,
        'text', r.remaining || ' ' || r.name || ' still to do with ' || v_left || case when v_left = 1 then ' day' else ' days' end
                || ' left, so the week was already lost and Sick Leave cannot cover it (Clause 19(b)).');
    end if;
  end loop;
  return jsonb_build_object('ok', true, 'days_left', v_left, 'text', '');
end $$;

-- Weeks of Annual Leave a member has booked in a calendar year (a week belongs to the year its Monday is in).
create or replace function public.annual_used(p_user uuid, p_year int) returns int
language sql stable security definer set search_path = public as $$
  select count(*)::int from generate_series(date_trunc('week', make_date(p_year, 1, 1)), make_date(p_year, 12, 31), interval '7 days') w(d)
  where extract(year from w.d)::int = p_year and public.stored_leave_kind(p_user, w.d::date) = 'annual'
$$;

create or replace function public.leave_json(l public.leave_requests, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', l.id, 'user_id', l.user_id, 'nickname', p.nickname, 'kind', l.kind, 'by_week', l.by_week, 'source', l.source,
    'start_date', l.start_date, 'end_date', l.end_date, 'approved_until', l.approved_until, 'status', l.status, 'note', l.note,
    'weeks', case when l.by_week then ((l.end_date - l.start_date + 1) / 7) end,
    'has_certificate', l.certificate_path is not null,
    'certificate_path', case when l.user_id = p_viewer or v.is_admin then l.certificate_path end,
    'is_mine', l.user_id = p_viewer,
    'state', case when l.end_date < w.cur then 'past'
                  when l.start_date > w.cur + case when l.by_week then 6 else 0 end then 'upcoming' else 'current' end)
  from public.profiles p, public.profiles v,
       lateral (select case when l.by_week then public.week_of(p.timezone)
                            else (public.app_now() at time zone p.timezone)::date end as cur) w
  where p.id = l.user_id and v.id = p_viewer
$$;

create or replace function public.get_leave() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_today date; v_week date; v_year int; v_mine jsonb; v_pending jsonb := '[]'::jsonb; v_all jsonb := '[]'::jsonb;
begin
  perform public.roll_goals();
  select * into s from public.settings where id = 1;
  v_today := (public.app_now() at time zone m.timezone)::date;
  v_week := public.week_of(m.timezone);
  v_year := extract(year from v_week + 7)::int;
  select coalesce(jsonb_agg(public.leave_json(l, m.id) order by l.start_date desc), '[]'::jsonb)
    into v_mine
    from (select * from public.leave_requests where user_id = m.id order by start_date desc limit 20) l;
  if m.is_admin then
    select coalesce(jsonb_agg(public.leave_json(l, m.id) order by l.created_at), '[]'::jsonb)
      into v_pending
      from public.leave_requests l where l.status = 'pending';
    -- Everyone's leave that is current, upcoming, or finished in the last 4 weeks.
    select coalesce(jsonb_agg(public.leave_json(l, m.id) order by l.start_date desc), '[]'::jsonb)
      into v_all
      from public.leave_requests l where l.end_date >= v_today - 28;
  end if;
  return jsonb_build_object(
    'today', v_today, 'week_start', v_week, 'min_days', s.leave_min_days, 'is_admin', m.is_admin,
    'annual', jsonb_build_object('year', extract(year from v_week)::int, 'weeks', s.annual_leave_weeks,
                'used', public.annual_used(m.id, extract(year from v_week)::int),
                'next_year', v_year, 'next_used', public.annual_used(m.id, v_year)),
    'this_week', jsonb_build_object('kind', public.leave_kind(m.id, v_week), 'on_leave', public.on_leave(m.id, v_week),
                   'days', public.leave_days(m.id, v_week)),
    'next_week', jsonb_build_object('kind', public.stored_leave_kind(m.id, v_week + 7), 'on_leave', public.stored_leave_kind(m.id, v_week + 7) is not null,
                   'days', public.leave_days(m.id, v_week + 7)),
    'sick_now', public.sick_check(m.id),
    'sick_last_week', public.stored_leave_kind(m.id, v_week - 7) = 'sick',
    'leaves', v_mine, 'pending', v_pending, 'all', v_all);
end $$;

-- Book leave in whole weeks (Clause 19), starting on a Monday.
--   annual   requested before it begins, so from next week; up to the yearly entitlement, and any
--            weeks beyond it are Unpaid Leave. It cannot be refused.
--   sick     from this week (if the week can still be covered) or later, never backdated. One week
--            needs nothing. Longer needs a medical certificate, or the President or VP to approve
--            the extra weeks; if they decline, those weeks become Unpaid Leave. A week straight
--            after a week of Sick Leave counts as more than one week.
drop function if exists public.request_leave(text, date, date, text);
create or replace function public.request_leave(p_kind text, p_start date, p_weeks int, p_note text default '',
  p_certificate text default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  s public.settings; v_cur date; v_end date; v_cert text := nullif(btrim(coalesce(p_certificate, '')), '');
  v_note text := left(btrim(coalesce(p_note, '')), 280); v_free int; c jsonb;
  i int; w date; v_kind text; v_block_kind text; v_block_start date; v_year int; v_used int; v_added jsonb := '{}'::jsonb;
begin
  select * into s from public.settings where id = 1;
  v_cur := public.week_of(m.timezone);
  if p_kind is null or p_kind not in ('annual', 'sick') then raise exception 'Choose Annual Leave or Sick Leave.'; end if;
  if p_start is null or extract(isodow from p_start) <> 1 then raise exception 'Leave starts on a Monday.'; end if;
  if p_weeks is null or p_weeks < 1 or p_weeks > 26 then raise exception 'Choose between 1 and 26 weeks.'; end if;
  v_end := p_start + 7 * p_weeks - 1;
  if p_kind = 'annual' and p_start <= v_cur then
    raise exception 'Annual Leave has to be booked before it starts, so the earliest is next week.';
  end if;
  if p_kind = 'sick' and p_start < v_cur then raise exception 'Sick Leave cannot be backdated.'; end if;
  if p_start > v_cur + 7 * 26 then raise exception 'That is more than six months away.'; end if;
  for i in 0 .. p_weeks - 1 loop
    if public.stored_leave_kind(m.id, p_start + 7 * i) is not null then
      raise exception 'You already have leave in the week of %.', to_char(p_start + 7 * i, 'FMDD Mon');
    end if;
  end loop;
  if v_cert is not null then
    if v_cert not like (m.id::text || '/%') then raise exception 'That photo is not yours.'; end if;
    if not exists (select 1 from storage.objects where bucket_id = 'proof' and name = v_cert) then
      raise exception 'The certificate did not upload. Try again.';
    end if;
  end if;

  if p_kind = 'sick' then
    if p_start = v_cur then
      if public.auto_unpaid(m.id, v_cur) then raise exception 'You are on Unpaid Leave this week.'; end if;
      c := public.sick_check(m.id);
      if not (c->>'ok')::boolean then raise exception '%', c->>'text'; end if;
    end if;
    v_free := case when public.stored_leave_kind(m.id, p_start - 7) = 'sick' then 0 else 1 end;
    insert into public.leave_requests (user_id, kind, by_week, start_date, end_date, approved_until, status, note, certificate_path, created_at)
    values (m.id, 'sick', true, p_start, v_end,
            case when p_weeks <= v_free or v_cert is not null then v_end else p_start + 7 * v_free - 1 end,
            case when p_weeks <= v_free or v_cert is not null then 'approved' else 'pending' end,
            v_note, v_cert, public.app_now());
  else
    -- Split into Annual Leave while the entitlement lasts, then Unpaid Leave.
    for i in 0 .. p_weeks loop
      w := p_start + 7 * i;
      if i < p_weeks then
        v_year := extract(year from w)::int;
        v_used := public.annual_used(m.id, v_year) + coalesce((v_added->>v_year::text)::int, 0);
        v_kind := case when v_used < s.annual_leave_weeks then 'annual' else 'unpaid' end;
        if v_kind = 'annual' then
          v_added := jsonb_set(v_added, array[v_year::text], to_jsonb(coalesce((v_added->>v_year::text)::int, 0) + 1));
        end if;
      else
        v_kind := null;
      end if;
      if v_block_kind is not null and v_kind is distinct from v_block_kind then
        insert into public.leave_requests (user_id, kind, by_week, start_date, end_date, approved_until, status, note, created_at)
        values (m.id, v_block_kind, true, v_block_start, w - 1, w - 1, 'approved', v_note, public.app_now());
        v_block_kind := null;
      end if;
      if v_kind is not null and v_block_kind is null then
        v_block_kind := v_kind; v_block_start := w;
      end if;
    end loop;
  end if;
  return public.get_leave();
end $$;

-- A medical certificate added later: Sick Leave waiting on the Executive is then approved in full.
create or replace function public.add_certificate(p_id uuid, p_path text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.leave_requests; v_path text := nullif(btrim(coalesce(p_path, '')), '');
begin
  select * into l from public.leave_requests where id = p_id and user_id = m.id;
  if l.id is null or l.kind <> 'sick' then raise exception 'That Sick Leave was not found.'; end if;
  if v_path is null or v_path not like (m.id::text || '/%') then raise exception 'That photo is not yours.'; end if;
  if not exists (select 1 from storage.objects where bucket_id = 'proof' and name = v_path) then
    raise exception 'The certificate did not upload. Try again.';
  end if;
  update public.leave_requests
    set certificate_path = v_path,
        approved_until = case when status = 'pending' then end_date else approved_until end,
        status = case when status = 'pending' then 'approved' else status end
    where id = l.id;
  return public.get_leave();
end $$;

-- Cancel leave that has not started, or end it after the current week (leave is whole weeks).
-- Older leave booked by the day ends today, as before. Activated Unpaid Leave stays (its fee is due).
create or replace function public.cancel_leave(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.leave_requests; v_today date; v_cur date;
begin
  v_today := (public.app_now() at time zone m.timezone)::date;
  v_cur := public.week_of(m.timezone);
  select * into l from public.leave_requests where id = p_id and user_id = m.id;
  if l.id is null then raise exception 'That leave was not found.'; end if;
  if not l.by_week then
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
  end if;
  if l.source = 'activated' then raise exception 'Activated Unpaid Leave cannot be cancelled.'; end if;
  if l.end_date <= v_cur + 6 then raise exception 'That leave finishes by the end of this week anyway.'; end if;
  if l.start_date > v_cur then
    delete from public.leave_requests where id = l.id;
  else
    update public.leave_requests
      set end_date = v_cur + 6,
          approved_until = least(approved_until, v_cur + 6),
          status = case when status = 'pending' and approved_until >= v_cur + 6 then 'approved' else status end
      where id = l.id;
  end if;
  return public.get_leave();
end $$;

-- The President or VP approves or declines Sick Leave beyond one week without a certificate.
-- Declined: the extra weeks are Unpaid Leave instead (Clause 19(b)).
create or replace function public.decide_leave(p_id uuid, p_approve boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  l public.leave_requests;
begin
  if not m.is_admin then raise exception 'Only the Executive can do that.'; end if;
  select * into l from public.leave_requests where id = p_id for update;
  if l.id is null then raise exception 'That leave was not found.'; end if;
  if l.user_id = m.id then raise exception 'The other member of the Executive has to decide your own leave.'; end if;
  if l.status <> 'pending' then raise exception 'That leave has already been decided.'; end if;
  update public.leave_requests
    set status = case when p_approve then 'approved' else 'declined' end,
        approved_until = case when p_approve then end_date else approved_until end,
        decided_by = m.id, decided_at = public.app_now()
    where id = l.id;
  if not p_approve and l.by_week and l.approved_until < l.end_date then
    insert into public.leave_requests (user_id, kind, by_week, start_date, end_date, approved_until, status, note, decided_by, decided_at, created_at)
    values (l.user_id, 'unpaid', true, l.approved_until + 1, l.end_date, l.end_date, 'approved',
            'Sick Leave beyond a week, not approved', m.id, public.app_now(), public.app_now());
  end if;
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
      'activity', case when g.generic and l.activity is not null and lower(l.activity) <> lower(g.activity)
                       then l.activity || ' (' || g.activity || ')' else coalesce(g.activity, l.activity) end,
      'category', coalesce(g.category, l.category), 'duration_min', l.duration_min,
      'logged_at', l.logged_at, 'photo_path', l.photo_path,
      -- The Day it was done (Clause 14); the feed itself stays in the order things were posted.
      'done_at', coalesce(l.done_at, l.logged_at), 'local_day', l.local_day,
      'logged_later', (l.logged_at at time zone p.timezone)::date > l.local_day, 'late_proof', l.late_proof,
      'late_fee', (select sum(e.amount) from public.ledger e where e.log_id = l.id and e.kind = 'late_proof' and e.status in ('owed', 'paid')),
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
-- The live version named its argument p_min; Postgres can't rename it in place.
drop function if exists public.rank_index(int);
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

-- ------------------------------------------------------- swaps & double-ups ---

create or replace function public.request_json(r public.approval_requests, p_viewer uuid) returns jsonb
language sql stable security definer set search_path = public as $$
  select jsonb_build_object(
    'id', r.id, 'user_id', r.user_id, 'nickname', (select nickname from public.profiles where id = r.user_id),
    'kind', r.kind, 'week_start', r.week_start, 'goal_id', r.goal_id, 'from_activity', r.from_activity,
    'to_activity', r.to_activity, 'to_category', r.to_category, 'day', r.day, 'reason', r.reason,
    'status', r.status, 'created_at', r.created_at, 'decision_note', r.decision_note,
    'decided_name', (select nickname from public.profiles where id = r.decided_by), 'decided_at', r.decided_at,
    'used', r.used_log is not null,
    'is_mine', r.user_id = p_viewer,
    'can_decide', r.status = 'pending' and public.can_approve(p_viewer, r.user_id, r.created_at))
$$;

-- This week's requests: the member's own, and (for officers) the ones waiting for a decision.
create or replace function public.get_requests() returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  v_cur date := public.week_of(m.timezone);
begin
  return jsonb_build_object(
    'week_start', v_cur,
    'locked', public.edit_until(m.id, v_cur) is null,
    'today', (public.app_now() at time zone m.timezone)::date,
    'mine', (select coalesce(jsonb_agg(public.request_json(r, m.id) order by r.created_at desc), '[]'::jsonb)
             from public.approval_requests r where r.user_id = m.id and r.week_start = v_cur and r.status <> 'cancelled'),
    'waiting', case when m.is_admin or m.is_attorney or m.is_treasurer then
                 (select coalesce(jsonb_agg(public.request_json(r, m.id) order by r.created_at), '[]'::jsonb)
                  from public.approval_requests r join public.profiles p on p.id = r.user_id
                  where r.status = 'pending' and r.user_id <> m.id
                    and r.week_start = public.week_of(p.timezone)
                    and (r.kind = 'swap' or r.day >= (public.app_now() at time zone p.timezone)::date))
               else '[]'::jsonb end);
end $$;

-- Clause 12: after the lock, a goal can only be swapped for an injury, with prior approval.
-- The request names the injury and the substitute; once approved, one session moves from the
-- old goal to the substitute, and the substitute can be logged.
drop function if exists public.request_swap(uuid, text, text, text);
create or replace function public.request_swap(p_goal uuid, p_activity text, p_category text, p_injury text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  g public.goals; v_cur date := public.week_of(m.timezone);
  v_activity text := btrim(coalesce(p_activity, '')); v_injury text := btrim(coalesce(p_injury, '')); v_left int;
begin
  select * into g from public.goals where id = p_goal and user_id = m.id;
  if g.id is null then raise exception 'That goal was not found.'; end if;
  if g.week_start <> v_cur then raise exception 'Swaps are only for this week''s goals.'; end if;
  if public.edit_until(m.id, v_cur) is not null then
    raise exception 'Your goals are not locked yet, so just change them on the Goals screen.';
  end if;
  if length(v_injury) < 3 then raise exception 'Say what the injury is. Swaps are only for an injury (Clause 12).'; end if;
  if length(v_activity) < 1 or length(v_activity) > 40 then raise exception 'Say what you will do instead (up to 40 characters).'; end if;
  if coalesce(p_category, '') not in ('physical', 'lifestyle', 'recovery') then raise exception 'Unknown activity type.'; end if;
  if lower(v_activity) = lower(g.activity) then raise exception 'That is the same activity.'; end if;
  v_left := g.target - (select count(*) from public.logs l where l.goal_id = g.id)
            - (select count(*) from public.approval_requests r where r.goal_id = g.id and r.kind = 'swap' and r.status = 'pending');
  if v_left < 1 then raise exception 'All of "%" is already done or waiting on a swap.', g.activity; end if;
  insert into public.approval_requests (user_id, week_start, kind, goal_id, from_activity, to_activity, to_category, reason, created_at)
    values (m.id, v_cur, 'swap', g.id, g.activity, v_activity, p_category, left(v_injury, 280), public.app_now());
  return public.get_requests();
end $$;

-- Clause 15(a): a second session of the same activity today counts only if approved before it.
create or replace function public.request_double(p_goal uuid, p_activity text default null, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  g public.goals; v_cur date := public.week_of(m.timezone); v_day date; v_activity text;
begin
  select * into g from public.goals where id = p_goal and user_id = m.id;
  if g.id is null then raise exception 'That goal was not found.'; end if;
  if g.week_start <> v_cur then raise exception 'That goal is not from this week.'; end if;
  v_day := (public.app_now() at time zone m.timezone)::date;
  v_activity := case when g.generic then nullif(btrim(coalesce(p_activity, '')), '') else g.activity end;
  if v_activity is null then raise exception 'Say which activity you want to do twice today.'; end if;
  if g.doubles then raise exception 'You declared double sessions for "%", so a second one today already counts.', g.activity; end if;
  if exists (select 1 from public.approval_requests where user_id = m.id and kind = 'double' and day = v_day
               and lower(from_activity) = lower(v_activity) and status in ('pending', 'approved') and used_log is null) then
    raise exception 'You have already asked about a second % today.', v_activity;
  end if;
  insert into public.approval_requests (user_id, week_start, kind, goal_id, from_activity, day, reason, created_at)
    values (m.id, v_cur, 'double', g.id, v_activity, v_day, left(btrim(coalesce(p_note, '')), 280), public.app_now());
  return public.get_requests();
end $$;

create or replace function public.cancel_request(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare m public.profiles := public.me();
begin
  update public.approval_requests set status = 'cancelled' where id = p_id and user_id = m.id and status = 'pending';
  if not found then raise exception 'Only a request still waiting for an answer can be cancelled.'; end if;
  return public.get_requests();
end $$;

-- Approve or decline, in the order of Clause 12. An approved swap moves one session from the old
-- goal to the substitute (adding to a goal of the same name and type if there is one).
drop function if exists public.decide_swap(uuid, boolean);
create or replace function public.decide_request(p_id uuid, p_approve boolean, p_note text default '') returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  r public.approval_requests; g public.goals; t public.profiles; v_done int; v_to uuid;
begin
  select * into r from public.approval_requests where id = p_id for update;
  if r.id is null or r.status <> 'pending' then raise exception 'That request is not waiting for an answer.'; end if;
  if r.user_id = m.id then raise exception 'Someone else has to decide your own request.'; end if;
  if not public.can_approve(m.id, r.user_id, r.created_at) then
    raise exception 'The President or VP decides first. The Attorney General can after 24 hours, then the Treasurer.';
  end if;
  select * into t from public.profiles where id = r.user_id;
  if r.week_start <> public.week_of(t.timezone) then raise exception 'That week has finished.'; end if;
  if r.kind = 'double' and r.day < (public.app_now() at time zone t.timezone)::date then
    raise exception 'That day has passed.';
  end if;
  if p_approve and r.kind = 'swap' then
    select * into g from public.goals where id = r.goal_id for update;
    if g.id is null then raise exception 'The goal being swapped no longer exists. Decline this one.'; end if;
    select count(*) into v_done from public.logs where goal_id = g.id;
    if g.target - v_done < 1 then raise exception 'All of "%" is already done, so there is nothing left to swap.', g.activity; end if;
    if g.target = 1 then
      update public.approval_requests set goal_id = null where goal_id = g.id and id <> r.id;
      update public.approval_requests set goal_id = null where id = r.id;
      delete from public.goals where id = g.id;
    else
      update public.goals set target = target - 1 where id = g.id;
    end if;
    select id into v_to from public.goals
      where user_id = r.user_id and week_start = r.week_start and lower(activity) = lower(r.to_activity) and category = r.to_category
      limit 1;
    if v_to is not null then
      update public.goals set target = least(14, target + 1) where id = v_to;
    else
      insert into public.goals (user_id, week_start, activity, category, target, position, created_at)
        values (r.user_id, r.week_start, r.to_activity, r.to_category, 1,
                coalesce((select max(position) + 1 from public.goals where user_id = r.user_id and week_start = r.week_start), 0),
                public.app_now());
    end if;
  end if;
  update public.approval_requests set status = case when p_approve then 'approved' else 'declined' end,
    decided_by = m.id, decided_at = public.app_now(), decision_note = left(btrim(coalesce(p_note, '')), 280)
    where id = r.id;
  return public.get_requests();
end $$;

-- -------------------------------------------------------------- disputes ---

create or replace function public.money_text(p numeric) returns text
language sql immutable as $$
  select '$' || case when p = trunc(p) then to_char(p, 'FM999990') else to_char(p, 'FM999990.00') end
$$;

-- An officer cannot review or decide a dispute they are part of (lodger, the member it is about,
-- or the seconder), nor while on automatic Unpaid Leave (Clauses 21 and 23(e)).
create or replace function public.dispute_party(d public.disputes, p_officer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select p_officer is null
      or p_officer in (d.lodger, coalesce(d.subject_user, d.lodger), coalesce(d.seconder, d.lodger))
      or exists (select 1 from public.profiles p where p.id = p_officer and (not p.active or public.auto_unpaid(p.id, public.week_of(p.timezone))))
$$;

-- Who reviews and mediates (Clause 23(c) and (e)): the Ombudsman, or the Attorney General when
-- the Ombudsman is part of it, or when it alleges an error in the Ombudsman's own notice,
-- check-in or strike.
create or replace function public.dispute_reviewer(d public.disputes) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p.id from public.profiles p where p.is_ombudsman and not d.about_ombudsman and not public.dispute_party(d, p.id)
      order by p.joined_at limit 1),
    (select p.id from public.profiles p where p.is_attorney and not public.dispute_party(d, p.id) order by p.joined_at limit 1))
$$;

-- Once reported, who may give the verdict now (Clause 23(d)): the President or VP for 24 hours,
-- then the Attorney General for 24 hours, then the Treasurer for 24 hours, skipping anyone who is
-- part of it; after that the matter goes to a weighted vote under Clause 6.
create or replace function public.dispute_stage(d public.disputes) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  v_stages text[] := '{}'; v_i int;
begin
  if d.status <> 'decision' or d.reported_at is null then return null; end if;
  if exists (select 1 from public.profiles p where p.is_admin and not public.dispute_party(d, p.id)) then v_stages := array_append(v_stages, 'exec'); end if;
  if exists (select 1 from public.profiles p where p.is_attorney and not public.dispute_party(d, p.id)) then v_stages := array_append(v_stages, 'ag'); end if;
  if exists (select 1 from public.profiles p where p.is_treasurer and not public.dispute_party(d, p.id)) then v_stages := array_append(v_stages, 'treasurer'); end if;
  v_i := floor(extract(epoch from public.app_now() - d.reported_at) / 86400)::int + 1;
  if v_i > coalesce(array_length(v_stages, 1), 0) then
    return jsonb_build_object('stage', 'vote', 'until', null);
  end if;
  return jsonb_build_object('stage', v_stages[v_i], 'until', d.reported_at + make_interval(days => v_i));
end $$;

-- May this member give the verdict right now?
create or replace function public.can_decide_dispute(d public.disputes, p_viewer uuid) returns boolean
language sql stable security definer set search_path = public as $$
  select coalesce((select case public.dispute_stage(d)->>'stage'
      when 'exec' then v.is_admin when 'ag' then v.is_attorney when 'treasurer' then v.is_treasurer else false end
    from public.profiles v where v.id = p_viewer), false)
    and not public.dispute_party(d, p_viewer)
$$;

-- The returning officer for the weighted vote (Clause 6(d)): the Attorney General, or the
-- Ombudsman if the Attorney General is part of it. They record the result here.
create or replace function public.dispute_returning_officer(d public.disputes) returns uuid
language sql stable security definer set search_path = public as $$
  select coalesce(
    (select p.id from public.profiles p where p.is_attorney and not public.dispute_party(d, p.id) order by p.joined_at limit 1),
    (select p.id from public.profiles p where p.is_ombudsman and not public.dispute_party(d, p.id) order by p.joined_at limit 1))
$$;

-- The day the disputed decision or event happened, in the lodger's time zone.
create or replace function public.dispute_event_date(d public.disputes) returns date
language sql stable security definer set search_path = public as $$
  select coalesce(d.ref_date, (d.ref_at at time zone (select timezone from public.profiles where id = d.lodger))::date)
$$;

-- The $10 handling fee applies to a dispute about the lodger's own matter, or one that seeks to
-- cancel or reduce a forfeit, whoever lodges it; not to one alleging someone else failed to
-- comply (Clause 23(f)).
create or replace function public.dispute_needs_fee(d public.disputes) returns boolean
language sql stable as $$
  select d.kind = 'forfeit' or (d.kind = 'other' and d.fee_type = 'own')
$$;

-- One dispute as the app shows it, with what the viewer is allowed to do.
create or replace function public.dispute_json(p_id uuid, p_viewer uuid) returns jsonb
language plpgsql stable security definer set search_path = public as $$
declare
  d public.disputes; v public.profiles; s public.settings; l public.profiles;
  v_party boolean; v_deadline timestamptz; v_seconders jsonb := '[]'::jsonb; v_reviewer uuid; v_stage jsonb;
  v_live boolean; v_needs_confirm boolean;
begin
  select * into d from public.disputes where id = p_id;
  if d.id is null then return null; end if;
  select * into v from public.profiles where id = p_viewer;
  select * into l from public.profiles where id = d.lodger;
  select * into s from public.settings where id = 1;
  v_party := public.dispute_party(d, v.id);
  v_deadline := case when public.dispute_event_date(d) is null then null else public.dispute_deadline(public.dispute_event_date(d), l.timezone) end;
  v_reviewer := public.dispute_reviewer(d);
  v_stage := public.dispute_stage(d);
  v_live := d.status in ('fee', 'open', 'mediation', 'agreed', 'decision');
  v_needs_confirm := d.kind = 'forfeit' and d.agreement_amount is not null
                     and d.agreement_amount < coalesce((select amount from public.ledger where id = d.ledger_id), 0);
  if d.lodger = v.id and d.status in ('draft', 'advice') then
    select coalesce(jsonb_agg(jsonb_build_object('id', p.id, 'nickname', p.nickname) order by p.nickname), '[]'::jsonb)
      into v_seconders from public.profiles p
      where p.active and p.eligible and p.id <> d.lodger and p.id is distinct from d.subject_user;
  end if;
  return jsonb_build_object(
    'id', d.id, 'kind', d.kind, 'status', d.status, 'fee_type', d.fee_type, 'needs_fee', public.dispute_needs_fee(d),
    'ref_date', d.ref_date, 'about_ombudsman', d.about_ombudsman,
    'lodger', d.lodger, 'lodger_name', l.nickname,
    'subject_user', d.subject_user, 'subject_name', (select nickname from public.profiles where id = d.subject_user),
    'subject_label', d.subject_label, 'ledger_id', d.ledger_id, 'log_id', d.log_id, 'goals_week', d.goals_week,
    'disputed_amount', (select amount from public.ledger where id = d.ledger_id),
    'log_photo', (select photo_path from public.logs where id = d.log_id),
    'standing', d.standing, 'grounds', d.grounds, 'evidence', d.evidence, 'evidence_paths', to_jsonb(d.evidence_paths),
    'seconder', d.seconder, 'seconder_name', (select nickname from public.profiles where id = d.seconder),
    'seconded_at', d.seconded_at, 'seconder_declined', d.seconder_declined,
    'advice', case when d.lodger = v.id or v.is_ombudsman then d.advice else '' end,
    'advice_name', case when d.lodger = v.id or v.is_ombudsman then (select nickname from public.profiles where id = d.advice_by) end,
    'advice_at', case when d.lodger = v.id or v.is_ombudsman then d.advice_at end)
  || jsonb_build_object(
    'reviewer_name', (select nickname from public.profiles where id = v_reviewer),
    'valid_at', d.valid_at, 'mediation_until', d.valid_at + interval '7 days',
    'agreement', d.agreement, 'agreement_amount', d.agreement_amount, 'agreement_refund', d.agreement_refund,
    'agreed_name', (select nickname from public.profiles where id = d.agreed_by), 'agreed_at', d.agreed_at,
    'recorded_name', (select nickname from public.profiles where id = d.recorded_by), 'recorded_at', d.recorded_at,
    'confirmed_name', (select nickname from public.profiles where id = d.confirmed_by), 'confirmed_at', d.confirmed_at,
    'needs_confirm', v_needs_confirm,
    'findings', d.findings, 'findings_name', (select nickname from public.profiles where id = d.findings_by), 'findings_at', d.findings_at,
    'reported_at', d.reported_at, 'stage', v_stage->>'stage', 'stage_until', v_stage->>'until',
    'decision', d.decision, 'decided_how', d.decided_how,
    'decided_name', (select nickname from public.profiles where id = d.decided_by), 'decided_at', d.decided_at)
  || jsonb_build_object(
    'fee', coalesce((select amount from public.ledger where id = d.fee_entry), s.dispute_fee),
    'fee_status', (select status from public.ledger where id = d.fee_entry),
    'lodged_at', d.lodged_at, 'created_at', d.created_at, 'ref_at', d.ref_at,
    'deadline', v_deadline, 'past_deadline', v_deadline is not null and public.app_now() > v_deadline,
    'is_mine', d.lodger = v.id,
    'can_edit', d.lodger = v.id and d.status = 'draft',
    'can_ask', d.lodger = v.id and d.status = 'draft'
               and exists (select 1 from public.profiles o where o.is_ombudsman and o.active and o.id <> d.lodger),
    'can_lodge', d.lodger = v.id and d.status = 'draft',
    'can_delete', d.lodger = v.id and d.status in ('draft', 'advice'),
    'can_withdraw', d.lodger = v.id and d.status in ('seconding', 'fee', 'open', 'mediation', 'decision'),
    'can_advise', v.is_ombudsman and d.status = 'advice' and d.lodger <> v.id,
    'can_second', d.status = 'seconding' and d.seconder = v.id,
    'can_mediate', d.status in ('open', 'mediation') and v_reviewer = v.id,
    'can_record', d.status = 'agreed' and d.recorded_at is null and v.is_attorney and d.agreed_by is distinct from v.id,
    'can_confirm', d.status = 'agreed' and v_needs_confirm and d.confirmed_at is null and v.is_admin and not v_party,
    'can_decide', d.status = 'decision' and public.can_decide_dispute(d, v.id),
    'can_dismiss', v_live and d.status <> 'agreed' and v.is_admin and not v_party,
    'can_record_vote', d.status = 'decision' and v_stage->>'stage' = 'vote' and public.dispute_returning_officer(d) = v.id,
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
      (d.status in ('upheld', 'dismissed', 'withdrawn', 'resolved')) as closed,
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
        when d.status in ('open', 'mediation') and public.dispute_reviewer(d) = m.id then 'Review and mediate'
        when d.status = 'agreed' and d.recorded_at is null and m.is_attorney and d.agreed_by is distinct from m.id then 'Record the agreement'
        when d.status = 'agreed' and d.confirmed_at is null and m.is_admin and not public.dispute_party(d, m.id)
             and d.kind = 'forfeit' and d.agreement_amount is not null
             and d.agreement_amount < coalesce((select amount from public.ledger where id = d.ledger_id), 0) then 'Confirm the agreement'
        when d.status = 'decision' and public.can_decide_dispute(d, m.id) then 'Give the verdict'
        when d.status = 'decision' and public.dispute_stage(d)->>'stage' = 'vote' and public.dispute_returning_officer(d) = m.id then 'Record the vote'
        when d.status = 'fee' and d.lodger = m.id then 'Pay the fee'
      end as what) n
    where d.lodger = m.id
       or d.status not in ('draft', 'advice')
       or (d.status = 'advice' and m.is_ombudsman)
    order by d.created_at desc
    limit 200
  ) x;
  return jsonb_build_object('disputes', v, 'fee', (select dispute_fee from public.settings where id = 1),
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

-- Start or update a draft. What is being disputed is fixed when the draft is started: a Kitty
-- entry (p_ref = its id), a session (a log id), someone's goals for a week ("<member id>:<monday>"),
-- or anything else (no p_ref; the member says when it happened and whether it is their own matter).
drop function if exists public.save_dispute(uuid, text, text, text, uuid, text, text, jsonb);
create or replace function public.save_dispute(p_id uuid default null, p_kind text default null, p_ref text default null,
  p_standing text default null, p_seconder uuid default null, p_grounds text default '', p_evidence text default '',
  p_evidence_paths jsonb default '[]'::jsonb, p_fee_type text default null, p_ref_date date default null,
  p_about_ombudsman boolean default null) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; e public.ledger; l public.logs; g public.goals; t public.profiles;
  v_paths text[]; v_week date; v_total int; v_existing uuid; v_standing text := coalesce(p_standing, 'affected');
begin
  if v_standing not in ('affected', 'seconded', 'attorney') then raise exception 'Choose your standing.'; end if;
  if v_standing = 'attorney' and not m.is_attorney then raise exception 'Only the Attorney General can lodge without a seconder.'; end if;
  if p_fee_type is not null and p_fee_type not in ('own', 'other') then raise exception 'Choose what kind of dispute this is.'; end if;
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
      d.ledger_id := e.id; d.subject_user := e.user_id; d.ref_at := e.created_at; d.fee_type := 'own';
      d.subject_label := case when e.kind = 'forfeit' then 'Forfeit, week of ' || to_char(e.week_start, 'FMDD Mon')
                              else coalesce(nullif(e.note, ''), 'Fee') end
                         || ' · ' || t.nickname || ' · ' || public.money_text(e.amount);
    elsif p_kind = 'log' then
      select * into l from public.logs where id = nullif(p_ref, '')::uuid;
      if l.id is null then raise exception 'That session was not found.'; end if;
      if l.user_id = m.id then raise exception 'You cannot dispute your own session.'; end if;
      select * into g from public.goals where id = l.goal_id;
      select * into t from public.profiles where id = l.user_id;
      d.log_id := l.id; d.subject_user := l.user_id; d.ref_at := l.logged_at; d.fee_type := 'other';
      d.subject_label := t.nickname || ': ' || coalesce(case when g.generic then l.activity end, g.activity, l.activity)
                         || case when l.extra then ' (extra)' else '' end
                         || ', ' || l.duration_min || ' min, '
                         || to_char(l.logged_at at time zone t.timezone, 'Dy FMDD Mon FMHH12:MI am');
    elsif p_kind = 'goals' then
      select * into t from public.profiles where id = nullif(split_part(coalesce(p_ref, ''), ':', 1), '')::uuid;
      v_week := nullif(split_part(coalesce(p_ref, ''), ':', 2), '')::date;
      if t.id is null or v_week is null then raise exception 'Those goals were not found.'; end if;
      if t.id = m.id then raise exception 'You cannot dispute your own goals.'; end if;
      select coalesce(sum(target), 0) into v_total from public.goals where user_id = t.id and week_start = v_week;
      if v_total = 0 then raise exception '% declared no goals that week.', t.nickname; end if;
      d.goals_week := v_week; d.subject_user := t.id; d.ref_at := public.lock_at(v_week, t.timezone); d.fee_type := 'other';
      d.subject_label := t.nickname || '''s goals, week of ' || to_char(v_week, 'FMDD Mon') || ' (' || v_total || ' declared)';
    elsif p_kind = 'other' then
      d.subject_label := ''; d.fee_type := 'own';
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
    insert into public.disputes (id, lodger, kind, ledger_id, log_id, goals_week, subject_user, subject_label, ref_at, fee_type, created_at, updated_at)
      values (d.id, d.lodger, d.kind, d.ledger_id, d.log_id, d.goals_week, d.subject_user, d.subject_label, d.ref_at, d.fee_type,
              public.app_now(), public.app_now());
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
  if p_ref_date is not null and p_ref_date > (public.app_now() at time zone m.timezone)::date then
    raise exception 'That date is in the future.';
  end if;
  update public.disputes set
    standing = v_standing,
    seconder = case when v_standing = 'seconded' then p_seconder else null end,
    grounds = left(btrim(coalesce(p_grounds, '')), 2000),
    evidence = left(btrim(coalesce(p_evidence, '')), 2000),
    evidence_paths = v_paths,
    fee_type = case when kind = 'other' then coalesce(p_fee_type, fee_type) else fee_type end,
    ref_date = case when kind = 'other' then p_ref_date else ref_date end,
    about_ombudsman = case when kind = 'other' then coalesce(p_about_ombudsman, about_ombudsman) else about_ombudsman end,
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

-- Once lodged (and seconded if needed): if the handling fee applies it goes in the Kitty and the
-- dispute waits until it is paid; otherwise it goes straight to the Ombudsman.
create or replace function public.dispute_start(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  d public.disputes; s public.settings; l public.profiles; v_fee uuid;
begin
  select * into d from public.disputes where id = p_id for update;
  select * into s from public.settings where id = 1;
  select * into l from public.profiles where id = d.lodger;
  if public.dispute_needs_fee(d) and s.dispute_fee > 0 then
    insert into public.ledger (user_id, kind, amount, note, status, due_date, created_at)
      values (d.lodger, 'fee', s.dispute_fee, left('Dispute fee: ' || coalesce(nullif(d.subject_label, ''), 'dispute'), 140), 'owed',
              (public.app_now() at time zone l.timezone)::date + s.forfeit_due_days, public.app_now())
      returning id into v_fee;
    update public.disputes set status = 'fee', fee_entry = v_fee, updated_at = public.app_now() where id = d.id;
  else
    update public.disputes set status = 'mediation', valid_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  end if;
end $$;

create or replace function public.lodge_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_deadline timestamptz;
begin
  select * into d from public.disputes where id = p_id and lodger = m.id for update;
  if d.id is null then raise exception 'That dispute was not found.'; end if;
  if d.status <> 'draft' then raise exception 'This dispute has already been lodged.'; end if;
  if length(d.grounds) < 10 then raise exception 'Explain the grounds of the dispute.'; end if;
  if d.kind = 'other' and d.ref_date is null then raise exception 'Say when the decision or event happened.'; end if;
  v_deadline := public.dispute_deadline(public.dispute_event_date(d), m.timezone);
  if public.app_now() > v_deadline then
    raise exception 'Disputes have to be lodged by the end of the Sunday of the week after, and this one closed on %.',
      to_char((v_deadline - interval '1 minute') at time zone m.timezone, 'Dy FMDD Mon');
  end if;
  if d.standing = 'affected' and d.kind <> 'other' and d.subject_user is distinct from m.id then
    raise exception 'You are not directly affected by this, so another member has to second it.';
  end if;
  if d.standing = 'attorney' and not m.is_attorney then
    raise exception 'Only the Attorney General can lodge without a seconder.';
  end if;
  if d.standing = 'seconded' then
    if d.seconder is null then raise exception 'Choose a member to second this dispute.'; end if;
    update public.disputes set status = 'seconding', lodged_at = public.app_now(), updated_at = public.app_now() where id = d.id;
    return public.dispute_json(d.id, m.id);
  end if;
  update public.disputes set lodged_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  perform public.dispute_start(d.id);
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.second_dispute(p_id uuid, p_accept boolean) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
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
  update public.disputes set seconded_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  perform public.dispute_start(d.id);
  return public.dispute_json(d.id, m.id);
end $$;

-- Closing a dispute. Upheld: the handling fee is refunded (or waived if unpaid), a disputed forfeit
-- is waived, and a disputed session is removed from the record. Dismissed: a disputed forfeit is
-- due 10 days from now, since it was on hold while disputed (Clause 23(g)).
create or replace function public.close_dispute(p_id uuid, p_uphold boolean, p_note text, p_how text, p_by uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  d public.disputes; s public.settings; l public.profiles;
begin
  select * into d from public.disputes where id = p_id for update;
  select * into s from public.settings where id = 1;
  select * into l from public.profiles where id = d.lodger;
  if p_uphold then
    update public.ledger set status = case when status = 'paid' then 'refunded' else 'waived' end where id = d.fee_entry;
    if d.kind = 'forfeit' then update public.ledger set status = 'waived' where id = d.ledger_id; end if;
    if d.kind = 'log' and d.log_id is not null then
      perform public.note_change(d.subject_user, (select week_start from public.logs where id = d.log_id),
        'Removed: ' || d.subject_label, 'Dispute upheld', p_by);
      delete from public.logs where id = d.log_id;
    end if;
  elsif d.kind = 'forfeit' then
    update public.ledger set due_date = (public.app_now() at time zone l.timezone)::date + s.forfeit_due_days
      where id = d.ledger_id and status = 'owed';
  end if;
  update public.disputes set status = case when p_uphold then 'upheld' else 'dismissed' end,
    decision = left(p_note, 2000), decided_how = p_how, decided_by = p_by, decided_at = public.app_now(), updated_at = public.app_now()
    where id = d.id;
end $$;

-- Mediation reached an agreement (Clause 23(c)). The reviewer writes it down, with what happens to
-- a disputed forfeit (p_amount: the new amount, 0 to waive it, null to leave it) and whether the
-- handling fee is refunded. The Attorney General records it, and the Executive confirms it if it
-- waives or reduces a forfeit; then it is final.
create or replace function public.record_agreement(p_id uuid, p_text text, p_amount numeric default null, p_refund boolean default false) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_text text := btrim(coalesce(p_text, ''));
begin
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status not in ('open', 'mediation') then raise exception 'That dispute is not in mediation.'; end if;
  if public.dispute_reviewer(d) is distinct from m.id then raise exception 'Only the member reviewing this dispute can do that.'; end if;
  if length(v_text) < 5 then raise exception 'Write down what was agreed.'; end if;
  if p_amount is not null and (d.kind <> 'forfeit' or p_amount < 0
       or p_amount > (select amount from public.ledger where id = d.ledger_id)) then
    raise exception 'The forfeit can only stay the same, be reduced or be waived.';
  end if;
  update public.disputes set status = 'agreed', agreement = left(v_text, 2000), agreement_amount = p_amount,
    agreement_refund = coalesce(p_refund, false), agreed_by = m.id, agreed_at = public.app_now(),
    recorded_by = case when m.is_attorney then m.id end, recorded_at = case when m.is_attorney then public.app_now() end,
    updated_at = public.app_now()
    where id = d.id;
  perform public.finish_agreement(d.id);
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.finish_agreement(p_id uuid) returns void
language plpgsql security definer set search_path = public as $$
declare
  d public.disputes; s public.settings; l public.profiles; v_amount numeric;
begin
  select * into d from public.disputes where id = p_id for update;
  if d.status <> 'agreed' or d.recorded_at is null then return; end if;
  select amount into v_amount from public.ledger where id = d.ledger_id;
  if d.kind = 'forfeit' and d.agreement_amount is not null and d.agreement_amount < coalesce(v_amount, 0) and d.confirmed_at is null then
    return;
  end if;
  select * into s from public.settings where id = 1;
  select * into l from public.profiles where id = d.subject_user;
  if d.kind = 'forfeit' then
    if d.agreement_amount = 0 then
      update public.ledger set status = 'waived' where id = d.ledger_id;
    elsif d.agreement_amount is not null then
      update public.ledger set amount = d.agreement_amount,
        due_date = (public.app_now() at time zone coalesce(l.timezone, 'Australia/Melbourne'))::date + s.forfeit_due_days
        where id = d.ledger_id and status = 'owed';
    else
      update public.ledger set due_date = (public.app_now() at time zone coalesce(l.timezone, 'Australia/Melbourne'))::date + s.forfeit_due_days
        where id = d.ledger_id and status = 'owed';
    end if;
  end if;
  if d.agreement_refund then
    update public.ledger set status = case when status = 'paid' then 'refunded' else 'waived' end where id = d.fee_entry;
  end if;
  update public.disputes set status = 'resolved', updated_at = public.app_now() where id = d.id;
end $$;

create or replace function public.record_dispute_agreement(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
begin
  if not m.is_attorney then raise exception 'Only the Attorney General records an agreement.'; end if;
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'agreed' or d.recorded_at is not null then raise exception 'There is no agreement to record.'; end if;
  update public.disputes set recorded_by = m.id, recorded_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  perform public.finish_agreement(d.id);
  return public.dispute_json(d.id, m.id);
end $$;

create or replace function public.confirm_agreement(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
begin
  if not m.is_admin then raise exception 'Only the Executive confirms an agreement that waives or reduces a forfeit.'; end if;
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'agreed' or d.confirmed_at is not null then raise exception 'There is no agreement to confirm.'; end if;
  if public.dispute_party(d, m.id) then raise exception 'You are part of this dispute, so the other member of the Executive confirms it.'; end if;
  update public.disputes set confirmed_by = m.id, confirmed_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  perform public.finish_agreement(d.id);
  return public.dispute_json(d.id, m.id);
end $$;

-- Mediation did not resolve it: the reviewer reports findings and a recommendation, and the
-- verdict passes to the Executive (Clause 23(d)).
drop function if exists public.add_findings(uuid, text);
create or replace function public.report_dispute(p_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status not in ('open', 'mediation') then raise exception 'That dispute is not in mediation.'; end if;
  if public.dispute_reviewer(d) is distinct from m.id then raise exception 'Only the member reviewing this dispute can do that.'; end if;
  if length(v_note) < 5 then raise exception 'Write your findings and recommendation.'; end if;
  update public.disputes set status = 'decision', findings = left(v_note, 2000), findings_by = m.id, findings_at = public.app_now(),
    reported_at = public.app_now(), updated_at = public.app_now() where id = d.id;
  return public.dispute_json(d.id, m.id);
end $$;

-- The verdict, by whoever's turn it is (Clause 23(d)).
create or replace function public.decide_dispute(p_id uuid, p_uphold boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'decision' then raise exception 'That dispute is not waiting for a verdict.'; end if;
  if public.dispute_party(d, m.id) then raise exception 'You are part of this dispute, so someone else has to decide it.'; end if;
  if not public.can_decide_dispute(d, m.id) then
    raise exception 'It is not your turn to decide: the President or VP first, then the Attorney General, then the Treasurer, 24 hours each.';
  end if;
  if length(v_note) < 2 then raise exception 'Give a short reason for the verdict.'; end if;
  perform public.close_dispute(d.id, p_uphold, v_note, 'officer', m.id);
  return public.dispute_json(d.id, m.id);
end $$;

-- Frivolous or vexatious: the Executive can dismiss it at any stage, and the fee is kept (Clause 23(f)).
create or replace function public.dismiss_dispute(p_id uuid, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  if not m.is_admin then raise exception 'Only the Executive can dismiss a dispute.'; end if;
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status not in ('fee', 'open', 'mediation', 'decision') then raise exception 'That dispute is not open.'; end if;
  if public.dispute_party(d, m.id) then raise exception 'You are part of this dispute, so someone else has to deal with it.'; end if;
  if length(v_note) < 2 then raise exception 'Say why it is frivolous.'; end if;
  perform public.close_dispute(d.id, false, v_note, 'frivolous', m.id);
  return public.dispute_json(d.id, m.id);
end $$;

-- No officer gave a verdict in time: the weighted vote decides (Clause 6), and the returning
-- officer records the result.
create or replace function public.record_vote(p_id uuid, p_uphold boolean, p_note text) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes; v_note text := btrim(coalesce(p_note, ''));
begin
  select * into d from public.disputes where id = p_id for update;
  if d.id is null or d.status <> 'decision' or public.dispute_stage(d)->>'stage' <> 'vote' then
    raise exception 'That dispute is not waiting for a vote.';
  end if;
  if public.dispute_returning_officer(d) is distinct from m.id then raise exception 'Only the returning officer records the vote.'; end if;
  if length(v_note) < 2 then raise exception 'Write the result, with the points for and against.'; end if;
  perform public.close_dispute(d.id, p_uphold, v_note, 'vote', m.id);
  return public.dispute_json(d.id, m.id);
end $$;

-- Withdrawing does not refund a fee that was paid. A fee that was never paid is waived, since the
-- dispute never took effect.
create or replace function public.withdraw_dispute(p_id uuid) returns jsonb
language plpgsql security definer set search_path = public as $$
declare
  m public.profiles := public.me();
  d public.disputes;
begin
  select * into d from public.disputes where id = p_id and lodger = m.id
    and status in ('seconding', 'fee', 'open', 'mediation', 'decision') for update;
  if d.id is null then raise exception 'Only a lodged dispute that is still open can be withdrawn.'; end if;
  if d.status = 'fee' then
    update public.ledger set status = 'waived', note = left(note || ' (withdrawn before it was paid)', 140)
      where id = d.fee_entry and status = 'owed';
  end if;
  if d.kind = 'forfeit' then
    update public.ledger set due_date = (public.app_now() at time zone m.timezone)::date + (select forfeit_due_days from public.settings where id = 1)
      where id = d.ledger_id and status = 'owed' and d.status in ('open', 'mediation', 'decision');
  end if;
  update public.disputes set status = 'withdrawn', updated_at = public.app_now() where id = d.id;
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
           'is_ombudsman', p.is_ombudsman, 'is_attorney', p.is_attorney, 'is_treasurer', p.is_treasurer, 'avatar_path', p.avatar_path,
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
    is_treasurer = coalesce((p_patch->>'is_treasurer')::boolean, is_treasurer),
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
  if p_patch ? 'forfeit_amount' then s.forfeit_amount := (p_patch->>'forfeit_amount')::numeric; end if;
  if p_patch ? 'weekly_cap' then s.weekly_cap := (p_patch->>'weekly_cap')::numeric; end if;
  if p_patch ? 'late_fee_24' then s.late_fee_24 := (p_patch->>'late_fee_24')::numeric; end if;
  if p_patch ? 'late_fee_72' then s.late_fee_72 := (p_patch->>'late_fee_72')::numeric; end if;
  if p_patch ? 'late_fee_after' then s.late_fee_after := (p_patch->>'late_fee_after')::numeric; end if;
  if p_patch ? 'late_proof_fee' then s.late_proof_fee := (p_patch->>'late_proof_fee')::numeric; end if;
  if p_patch ? 'reused_proof_fee' then s.reused_proof_fee := (p_patch->>'reused_proof_fee')::numeric; end if;
  if p_patch ? 'activation_fee' then s.activation_fee := (p_patch->>'activation_fee')::numeric; end if;
  if p_patch ? 'annual_leave_weeks' then s.annual_leave_weeks := (p_patch->>'annual_leave_weeks')::int; end if;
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
  if least(s.forfeit_amount, s.weekly_cap, s.late_fee_24, s.late_fee_72, s.late_fee_after, s.late_proof_fee,
           s.reused_proof_fee, s.activation_fee) < 0
     or greatest(s.forfeit_amount, s.weekly_cap, s.late_fee_24, s.late_fee_72, s.late_fee_after, s.late_proof_fee,
                 s.reused_proof_fee, s.activation_fee) > 1000 then
    raise exception 'Forfeits and fees must be between 0 and 1000.';
  end if;
  if s.annual_leave_weeks < 0 or s.annual_leave_weeks > 52 then raise exception 'Annual Leave must be between 0 and 52 weeks.'; end if;
  update public.settings set group_name = s.group_name, min_goals = s.min_goals,
    min_physical_minutes = s.min_physical_minutes, forfeit_per_member = s.forfeit_per_member,
    forfeit_due_days = s.forfeit_due_days, join_code = s.join_code, first_week_grace = s.first_week_grace,
    leave_min_days = s.leave_min_days, dispute_fee = s.dispute_fee, dispute_days = s.dispute_days,
    season_keep_pct = s.season_keep_pct, season_keep_points = s.season_keep_points,
    forfeit_amount = s.forfeit_amount, weekly_cap = s.weekly_cap, late_fee_24 = s.late_fee_24, late_fee_72 = s.late_fee_72,
    late_fee_after = s.late_fee_after, late_proof_fee = s.late_proof_fee, reused_proof_fee = s.reused_proof_fee,
    activation_fee = s.activation_fee, annual_leave_weeks = s.annual_leave_weeks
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
    'log_extra', 'set_avatar', 'set_member_avatar', 'get_rewards', 'set_style', 'list_disputes', 'get_dispute', 'save_dispute', 'delete_dispute', 'ask_ombudsman', 'give_advice', 'lodge_dispute',
    'second_dispute', 'decide_dispute', 'withdraw_dispute',
    'repeat_full_week', 'activate_unpaid', 'get_checkins', 'add_certificate',
    'get_requests', 'request_swap', 'request_double', 'cancel_request', 'decide_request',
    'record_agreement', 'record_dispute_agreement', 'confirm_agreement', 'report_dispute', 'dismiss_dispute', 'record_vote',
    'clear_late_proof'];
  internal text[] := array['app_now', 'safe_tz', 'week_of', 'lock_at', 'me', 'week_complete', 'streak', 'edit_until',
    'leave_days', 'on_leave', 'eligible_count', 'roll_goals', 'dispute_json', 'money_text', 'reactions_json',
    'rank_index', 'bar_unlock', 'frame_unlock', 'rank_points', 'rank_state', 'badges_of', 'stamp_style', 'log_rank',
    'stored_leave_kind', 'undeclared', 'auto_unpaid', 'leave_kind', 'full_week', 'last_full_week', 'late_fee_now',
    'can_approve', 'note_change', 'dispute_deadline', 'week_charge', 'sick_check', 'annual_used', 'leave_json',
    'request_json', 'dispute_party', 'dispute_reviewer', 'dispute_stage', 'can_decide_dispute', 'dispute_returning_officer',
    'dispute_event_date', 'dispute_needs_fee', 'dispute_start', 'close_dispute', 'finish_agreement',
    'log_from', 'log_day', 'log_done_at', 'charge_late_proof'];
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
