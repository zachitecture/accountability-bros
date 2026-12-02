# Accountability Bros

A small web app for the Accountability Bros group chat. Members declare their goals on Monday, log each
session with a photo, and share a stamped image (name, activity, minutes, server time, tally) back to the
chat. The app keeps everyone's records, streaks and the Kitty ledger.

The chat stays the home. The app is a link you add to your phone's home screen.

## What version 1 does

| Screen | What it does |
| --- | --- |
| Log | Pick a goal (or log something extra), enter the time, take a photo, add a private note, get the stamped image, share it |
| Goals | Your last Full Week repeats automatically; change it until Monday 11:59 pm; missed Monday options; ask to swap (injury) or do two in a day; take leave |
| Group | Everyone's tally and streak, the feed, and season standings; tap a member for their record |
| Kitty | What is in the Kitty, what is owed, forfeits and fees; disputes (Clause 23) |
| More | Your name and profile picture; approvals and check-ins for the officers; for admins, the member list, the rules and leave |

These follow the Terms of Reference effective Mon 30 Nov 2026.

Missed Monday (Clauses 17(b), 20): declare late for $10 within 24 hours, $20 within 72, $50 after that; or repeat
your last Full Week for nothing; or, within 72 hours, take the week as Unpaid Leave for the late fee + $20. Still
nothing by the next Monday night means automatic Unpaid Leave until goals are set again. The Ombudsman sees who
to check in with under More.

Leave (Clause 19), in whole weeks: Annual Leave is booked before it starts, 4 weeks a year, then Unpaid Leave.
Sick Leave can start this week if the goals left could still be done in the days left; one week needs nothing,
longer needs a medical certificate or the President or VP, and declined weeks are Unpaid Leave.

Swaps and double-ups (Clauses 12, 15(a)): a goal can only be swapped for an injury, approved before the new
activity is done. The same activity twice in a day counts once, unless double sessions were declared on Monday
or approved first; otherwise the second is kept as an extra. General goals (e.g. Cardio) can be met by different
activities, which each count. The President or VP approves; after 24 hours the Attorney General, then the Treasurer.

Forfeits (Clause 17): $50 for missed goals; late declaration and late proof fees count toward a $50 cap a week;
reused proof is $50 on top. Weeks before 30 Nov keep the earlier amount ($5 x Eligible Members).

Disputes (Clause 23): lodge by the end of the following Sunday. A dispute about your own matter, or one asking to
cancel or reduce a forfeit, costs $10 and goes ahead once paid (refunded if it succeeds); reporting someone else
is free. The Ombudsman mediates (the Attorney General records any agreement, and the Executive confirms one that
reduces a forfeit); if that fails, the President or VP decides, then after 24 hours each the Attorney General
and the Treasurer, then a weighted vote. The Executive can dismiss a frivolous dispute. A forfeit under dispute
is on hold.

Record fixes (Clause 14): an admin can change someone's goals or remove an entry only with a reason, which
everyone sees on that member's record.

Extras: sessions that are not one of your goals. They never change the weekly tally; physical ones
go on the record and the feed. The stamp says EXTRA where the tally goes.

Ranks: 1 point for every completed week (every goal met), however many goals, counted from Mon 23 Nov 2026.
Iron, Bronze 2, Silver 4, Gold 7, Platinum 10, Diamond 13, Champion 18. Each rank colours the picture ring,
tally and rank badge, and unlocks a bar colour or frame for the stamp (More > Rank, badges and stamp style).
Seasons last 13 weeks; a new season keeps 50% of your points, up to 9 (both adjustable in the rules), and
unlocks stay. The Group tab's Standings list ranks the season by points, then streak. Badges (sessions in a
week, raised the bar, extras, streaks, completed weeks) are kept for good.

Not in yet: the Terms of Reference page, notifications, watch data.

## The rules the database enforces

These live in `supabase/schema.sql`, not in the app, so they cannot be bypassed from a phone.

- Time comes from the server. A member's week and Monday lock follow their own time zone.
- Goals for a week lock when Monday ends. After that they change only by an approved swap, or an admin fixing a fault (with a public reason).
- Someone who joins after the Monday lock has 24 hours to set goals for that first week. An admin can switch this off in More > Rules.
- A week under the minimum number of goals needs a written reason.
- Each log needs a photo in the member's own folder. A photo cannot be reused.
- A Physical session at or under the minimum minutes is flagged for the group. A second session of the same activity on the same day is kept as an extra unless declared or approved.
- A log can be undone by its owner for 15 minutes. After that only another admin can remove it, with a reason everyone sees.
- Forfeits are worked out by the database (week_charge). Kitty managers issue them, excuse weeks and mark payments, but never for their own entries.
- Nobody can read or write a table directly. The app can only call the functions in the schema, and each one checks who is calling.

The numbers (minimum goals, minimum minutes, forfeit per member, days to pay, join code) are settings an
admin changes in the More tab.

## Setting it up

1. **Supabase.** Create a project. Open the SQL editor, paste all of `supabase/schema.sql`, run it.
2. **Sign-in setting.** In Authentication, open the Email provider settings and turn **Confirm email** off.
   Supabase's built-in email only sends to the project owner, so confirmation emails would block everyone else.
3. **Connect the app.** Copy `.env.example` to `.env.production` and fill in the project URL and the
   publishable key.
4. **Host it.** Any static host works. Build command `npm run build`, output folder `dist`.
5. **First account.** The first person to create an account becomes the admin and needs no join code.
   Everyone after that needs the join code shown in More > Rules.

## Working on it

```
npm install
npm run dev:local    # the app on your computer against a local stand-in database (no Supabase needed)
npm run test:rules   # runs schema.sql in a local Postgres and checks every rule
npm run test:app     # builds the app and drives it in a browser against a local stand-in for Supabase
```

`npm run dev` on its own talks to whatever Supabase project `.env.local` points at. Don't point it at the
live project: you would be logging test sessions into the real group. See `CLAUDE.md` before contributing.

The tests never touch the real Supabase project. `tests/fake-supabase.mjs` is a small local server that
runs the real `schema.sql` in an in-process Postgres (PGlite) and answers the same calls Supabase would.

## Layout

```
supabase/schema.sql   tables, rules and functions (paste into Supabase)
src/screens/          one file per screen
src/image.js          photo shrinking and the stamped image
src/api.js            the only place that talks to Supabase
tests/                rule checks and the browser run-through
```
