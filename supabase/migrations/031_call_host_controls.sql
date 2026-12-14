-- ====================================================================
-- Crescamus migration 031: host controls for calls
-- Run in Supabase: SQL Editor -> New query -> paste this whole file -> Run.
--
-- cohost_ids:  people the host made co-host (they can mute and remove).
--              Kept here, not just in the live call, so a co-host who drops
--              out and rejoins is still a co-host.
-- removed_ids: people removed from the call; the call-room function won't
--              let them back in.
-- Only the call-room edge function (service role) reads or writes these.
-- ====================================================================

alter table public.call_rooms
  add column if not exists cohost_ids uuid[] not null default '{}',
  add column if not exists removed_ids uuid[] not null default '{}';
