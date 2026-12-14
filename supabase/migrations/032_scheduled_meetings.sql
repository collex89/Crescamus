-- ====================================================================
-- Crescamus migration 032: scheduled meetings
-- Run in Supabase: SQL Editor -> New query -> paste this whole file -> Run.
--
-- scheduled_at: when the host plans to hold the meeting (null = started
--               straight away). Only a guide: the host can start any time.
-- started_at:   when the host actually started it. Guests can only join
--               once this is set; until then their screen waits for it.
-- description:  optional note shown on the invite ("Bring your rosary").
-- Only the call-room edge function (service role) reads or writes these.
-- ====================================================================

alter table public.call_rooms
  add column if not exists scheduled_at timestamptz,
  add column if not exists started_at timestamptz,
  add column if not exists description text not null default '';

alter table public.call_rooms
  drop constraint if exists call_description_length;
alter table public.call_rooms
  add constraint call_description_length check (char_length(description) <= 300);

-- Meetings created before this update were all started on the spot.
update public.call_rooms
set started_at = created_at
where started_at is null and scheduled_at is null;

create index if not exists call_rooms_host_upcoming_idx
  on public.call_rooms (host_id, scheduled_at)
  where ended_at is null;
