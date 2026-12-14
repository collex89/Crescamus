-- ====================================================================
-- Crescamus migration 030: voice/video call rooms ("Pray Together")
-- Run in Supabase: SQL Editor -> New query -> paste this whole file -> Run.
--
-- One row per call someone starts. The audio/video itself runs on
-- LiveKit Cloud; this table only records which calls exist, who started
-- them and whether they've ended, so the call-room edge function can
-- decide who may join.
--
-- RLS is on with no policies on purpose: the code in a call link is what
-- lets someone in, so the list of codes must never be readable from the
-- app. Only the call-room function (service role) reads or writes here.
-- ====================================================================

create table if not exists public.call_rooms (
  id uuid primary key default gen_random_uuid(),
  code text not null unique,
  title text not null default 'Prayer call',
  host_id uuid not null references public.profiles (id) on delete cascade,
  created_at timestamptz not null default now(),
  ended_at timestamptz,
  constraint call_code_format check (code ~ '^[a-z0-9]{10}$'),
  constraint call_title_length check (char_length(title) between 1 and 80)
);

create index if not exists call_rooms_host_idx on public.call_rooms (host_id, created_at desc);

alter table public.call_rooms enable row level security;
