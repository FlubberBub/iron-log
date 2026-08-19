-- Iron Log — Supabase schema
-- Run this once in your Supabase project's SQL editor.

create extension if not exists "uuid-ossp";

-- One row per user: their weekday schedule, exercise templates, and PR history
create table if not exists user_settings (
  user_id uuid primary key references auth.users(id) on delete cascade,
  schedule jsonb not null default '{"0":"chest","1":"back","2":"shoulders","3":"legs","4":"arms","5":"rest","6":"rest"}',
  templates jsonb not null default '{}',
  pr jsonb not null default '{}',
  updated_at timestamptz not null default now()
);

-- One row per user per calendar date they trained
create table if not exists logs (
  id uuid primary key default uuid_generate_v4(),
  user_id uuid not null references auth.users(id) on delete cascade,
  log_date date not null,
  muscle text not null,
  completed boolean not null default false,
  exercises jsonb not null default '[]',
  updated_at timestamptz not null default now(),
  unique (user_id, log_date)
);

create index if not exists logs_user_date_idx on logs (user_id, log_date desc);

-- Lock every row to its owner
alter table user_settings enable row level security;
alter table logs enable row level security;

create policy "Users manage their own settings"
  on user_settings for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

create policy "Users manage their own logs"
  on logs for all
  using (auth.uid() = user_id)
  with check (auth.uid() = user_id);

-- ---------- Leaderboard additions ----------

-- Public display name per user (separate from auth.users, which is not directly readable)
create table if not exists profiles (
  user_id uuid primary key references auth.users(id) on delete cascade,
  display_name text not null,
  created_at timestamptz not null default now()
);

alter table profiles enable row level security;

-- Everyone signed in can see everyone's display name (needed for the leaderboard)
create policy "Any signed-in user can view display names"
  on profiles for select
  using (auth.role() = 'authenticated');

create policy "Users insert their own profile"
  on profiles for insert
  with check (auth.uid() = user_id);

create policy "Users update their own profile"
  on profiles for update
  using (auth.uid() = user_id);

-- Leaderboard: sessions completed + volume lifted, this calendar week (Mon-Sun).
-- SECURITY DEFINER so it can read across users' logs, but it only ever returns
-- aggregated counts — never anyone's exercises, weights, or reps individually.
create or replace function public.leaderboard_this_week()
returns table(display_name text, sessions_completed integer, weekly_volume numeric)
language sql
security definer
set search_path = public
as $$
  with week_logs as (
    select l.id, l.user_id, l.completed
    from logs l
    where l.log_date >= date_trunc('week', current_date)::date
      and l.log_date < (date_trunc('week', current_date) + interval '7 days')::date
  ),
  log_volumes as (
    select
      wl.id,
      wl.user_id,
      wl.completed,
      coalesce(sum(
        coalesce(nullif(s->>'weight','')::numeric, 0) *
        coalesce(nullif(s->>'reps','')::numeric, 0)
      ) filter (where (s->>'done')::boolean is true), 0) as log_volume
    from week_logs wl
    join logs l on l.id = wl.id
    left join lateral jsonb_array_elements(l.exercises) e on true
    left join lateral jsonb_array_elements(e->'sets') s on true
    group by wl.id, wl.user_id, wl.completed
  ),
  per_user as (
    select
      user_id,
      count(*) filter (where completed) as sessions_completed,
      sum(log_volume) as weekly_volume
    from log_volumes
    group by user_id
  )
  select
    coalesce(p.display_name, 'Anonymous') as display_name,
    coalesce(pu.sessions_completed, 0) as sessions_completed,
    coalesce(pu.weekly_volume, 0) as weekly_volume
  from profiles p
  left join per_user pu on pu.user_id = p.user_id
  order by sessions_completed desc, weekly_volume desc;
$$;

grant execute on function public.leaderboard_this_week() to authenticated;
