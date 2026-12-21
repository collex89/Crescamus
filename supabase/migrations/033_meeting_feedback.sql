-- ====================================================================
-- Crescamus migration 033: meeting feedback
-- Run in Supabase: SQL Editor -> New query -> paste this whole file -> Run.
--
-- After a meeting, people can rate it from 1 to 5 stars and/or leave a
-- comment. One row per person per meeting; sending again replaces it.
--
-- RLS is on with no policies on purpose: the app tells people that only
-- the Crescamus team sees this. Only the call-room edge function
-- (service role) writes here.
--
-- To read the feedback, run this in the SQL Editor:
--   select f.created_at, f.rating, f.comment, r.title as meeting,
--          p.full_name as from_person
--   from public.meeting_feedback f
--   join public.call_rooms r on r.id = f.room_id
--   join public.profiles p on p.id = f.user_id
--   order by f.created_at desc;
-- ====================================================================

create table if not exists public.meeting_feedback (
  room_id uuid not null references public.call_rooms (id) on delete cascade,
  user_id uuid not null references public.profiles (id) on delete cascade,
  rating smallint,
  comment text not null default '',
  created_at timestamptz not null default now(),
  primary key (room_id, user_id),
  constraint feedback_rating_range check (rating between 1 and 5),
  constraint feedback_comment_length check (char_length(comment) <= 1000),
  constraint feedback_not_empty check (rating is not null or comment <> '')
);

create index if not exists meeting_feedback_recent_idx on public.meeting_feedback (created_at desc);

alter table public.meeting_feedback enable row level security;
