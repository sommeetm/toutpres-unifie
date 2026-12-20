-- Sondages hebdomadaires (1 sondage actif par semaine, optionnellement ciblé par département)
create table if not exists public.weekly_polls (
  id text primary key,
  week_key text not null,
  question text not null,
  options jsonb not null default '[]'::jsonb,
  dept_code text,
  is_active boolean not null default true,
  closes_at timestamptz,
  created_at timestamptz not null default now()
);

-- Compteurs de votes agrégés (sans données personnelles)
create table if not exists public.poll_vote_counts (
  poll_id text not null references public.weekly_polls(id) on delete cascade,
  option_id text not null,
  votes bigint not null default 0,
  updated_at timestamptz not null default now(),
  primary key (poll_id, option_id)
);

create index if not exists idx_weekly_polls_active_week
  on public.weekly_polls (is_active, created_at desc);

alter table public.weekly_polls enable row level security;
alter table public.poll_vote_counts enable row level security;

-- Lecture publique des sondages actifs et de leurs compteurs
drop policy if exists "weekly_polls_select_public" on public.weekly_polls;
create policy "weekly_polls_select_public"
  on public.weekly_polls for select
  using (is_active = true);

drop policy if exists "poll_vote_counts_select_public" on public.poll_vote_counts;
create policy "poll_vote_counts_select_public"
  on public.poll_vote_counts for select
  using (true);

-- Fonction atomique pour voter ou changer d'option (anti-doublon léger côté client)
create or replace function public.vote_weekly_poll(
  p_poll_id text,
  p_option_id text,
  p_previous_option_id text default null
)
returns void
language plpgsql
security definer
set search_path = public
as $$
begin
  if p_poll_id is null or p_option_id is null then
    return;
  end if;

  if not exists (
    select 1 from public.weekly_polls
    where id = p_poll_id and is_active = true
  ) then
    return;
  end if;

  if p_previous_option_id is not null and p_previous_option_id <> p_option_id then
    update public.poll_vote_counts
    set votes = greatest(0, votes - 1),
        updated_at = now()
    where poll_id = p_poll_id
      and option_id = p_previous_option_id;
  end if;

  if p_previous_option_id is distinct from p_option_id then
    insert into public.poll_vote_counts (poll_id, option_id, votes, updated_at)
    values (p_poll_id, p_option_id, 1, now())
    on conflict (poll_id, option_id)
    do update set
      votes = public.poll_vote_counts.votes + 1,
      updated_at = now();
  end if;
end;
$$;

grant execute on function public.vote_weekly_poll(text, text, text) to anon, authenticated;
