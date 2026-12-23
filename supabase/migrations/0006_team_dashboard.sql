-- Infin8 OS: the team dashboard (one company Instagram account, seen by everyone).
--
-- * ig_days      the whole account on each of Meta's days (US Pacific time).
-- * ig_audience  who follows it: age, gender, countries, cities, in percent.
--
-- Who reads: everyone on the team (a profile that isn't removed) reads the numbers
-- of every admin's account: account, posts, history, followers, days, audience.
-- Asked anew on every query, so someone taken off the team, or no longer admin,
-- is out at once, also with a session that still works. Everyone keeps reading
-- their own, and posts linked in a shared space stay shared as in 0005
-- (`ig_shared_posts`). Only the Edge Function `instagram` writes.
--
-- The Instagram token isn't in any of these tables. It stays in Vault behind the
-- `ig_token_*` functions (0005), which nobody's app can call.
--
-- 0005 sets the narrower rules, the owner-only ping and the smaller cover limit:
-- whenever 0005 is run again (after a restore), run this file again after it.
--
-- Doesn't touch `records`. Older app versions keep working. Safe to run twice.
-- Apply this before deploying the `instagram` function and the app version that use it.

begin;

-- All tables at once or not at all: the app's reads would queue up behind a wait.
-- History before posts, the order a query takes them in, so the two can't block
-- each other.
set local lock_timeout = '5s';
lock table public.ig_post_stats, public.ig_posts, public.ig_followers, public.ig_accounts in access exclusive mode;

/* -------------------------------- tables -------------------------------- */

-- Like posts, these belong to the account row: "Erase" takes them along.
create table if not exists public.ig_days (
  owner_id uuid not null references public.ig_accounts (owner_id) on delete cascade,
  day date not null,
  -- Null: Instagram gave no number (never 0, which is a real value).
  views bigint,
  viewers bigint,
  reach bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saves bigint,
  reposts bigint,
  interactions bigint,
  profile_views bigint,
  link_taps bigint,
  followers integer,
  new_followers integer,
  read_at timestamptz not null default now(),
  primary key (owner_id, day)
);

create table if not exists public.ig_audience (
  owner_id uuid not null references public.ig_accounts (owner_id) on delete cascade,
  kind text not null check (kind in ('age', 'gender', 'country', 'city')),
  -- [{"key": "18-24", "share": 41.2}, ...], share = percent of the followers.
  slices jsonb not null,
  read_at timestamptz not null default now(),
  primary key (owner_id, kind)
);

/* ----------------------------- access rules ----------------------------- */

-- Whose numbers the signed-in account may see as part of the team: the admins'.
-- Nobody's for an account that is removed, unknown or not signed in. The rules
-- below run it once per query, not once per row.
create or replace function public.ig_team_owners()
returns table (owner_id uuid)
language sql
stable
security definer
set search_path = ''
rows 5
as $$
  select a.id
  from public.profiles a
  where a.is_admin and not a.removed
    and exists (select 1 from public.profiles me where me.id = (select auth.uid()) and not me.removed);
$$;

revoke all on function public.ig_team_owners() from anon, public;
grant execute on function public.ig_team_owners() to authenticated;

alter table public.ig_days enable row level security;
alter table public.ig_audience enable row level security;

drop policy if exists "Instagram account: read" on public.ig_accounts;
drop policy if exists "Instagram posts: read" on public.ig_posts;
drop policy if exists "Instagram history: read" on public.ig_post_stats;
drop policy if exists "Instagram followers: read" on public.ig_followers;
drop policy if exists "Instagram days: read" on public.ig_days;
drop policy if exists "Instagram audience: read" on public.ig_audience;

create policy "Instagram account: read" on public.ig_accounts for select to authenticated
  using (owner_id = (select auth.uid()) or owner_id in (select t.owner_id from public.ig_team_owners() t));
create policy "Instagram posts: read" on public.ig_posts for select to authenticated
  using (
    owner_id = (select auth.uid())
    or owner_id in (select t.owner_id from public.ig_team_owners() t)
    or (owner_id, id) in (select s.owner_id, s.post_id from public.ig_shared_posts() s)
  );
create policy "Instagram history: read" on public.ig_post_stats for select to authenticated
  using (
    owner_id = (select auth.uid())
    or owner_id in (select t.owner_id from public.ig_team_owners() t)
    or (owner_id, post_id) in (select s.owner_id, s.post_id from public.ig_shared_posts() s)
  );
create policy "Instagram followers: read" on public.ig_followers for select to authenticated
  using (owner_id = (select auth.uid()) or owner_id in (select t.owner_id from public.ig_team_owners() t));
create policy "Instagram days: read" on public.ig_days for select to authenticated
  using (owner_id = (select auth.uid()) or owner_id in (select t.owner_id from public.ig_team_owners() t));
create policy "Instagram audience: read" on public.ig_audience for select to authenticated
  using (owner_id = (select auth.uid()) or owner_id in (select t.owner_id from public.ig_team_owners() t));

-- New tables here are open to `anon` and `authenticated` by default.
revoke all on table public.ig_days, public.ig_audience from anon, public, authenticated;
grant select on table public.ig_days, public.ig_audience to authenticated;
grant select, insert, update, delete on table public.ig_days, public.ig_audience to service_role;

-- The same as in 0003. `is_admin` and `removed` now decide who reads the numbers, and
-- a restore opens them to everyone for their own profile.
revoke all on table public.profiles from anon, public, authenticated;
grant select on table public.profiles to authenticated;
grant update (name) on table public.profiles to authenticated;

/* --------------------------------- pings -------------------------------- */

-- As in 0005, and for an admin's account the whole team is told, not only the owner.
-- (live_ping sends one ping per person in a transaction, however often it is asked.)
create or replace function public.ig_accounts_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  owner uuid := coalesce(new.owner_id, old.owner_id);
begin
  if tg_op = 'UPDATE' and new.last_synced_at is not distinct from old.last_synced_at and new.status = old.status then
    return null;
  end if;
  perform public.live_ping(owner, 'metrics');
  if exists (select 1 from public.profiles a where a.id = owner and a.is_admin and not a.removed) then
    perform public.live_ping(p.id, 'metrics') from public.profiles p where not p.removed;
  end if;
  return null;
exception
  when others then return null; -- never fail a save over a ping
end;
$$;

revoke all on function public.ig_accounts_live() from anon, public, authenticated;

-- Someone taken off the team, or made or unmade admin: open apps look again, so
-- numbers that are no longer theirs to see also leave the screen.
create or replace function public.ig_team_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.live_ping(new.id, 'metrics');
  if new.is_admin or old.is_admin then
    perform public.live_ping(p.id, 'metrics') from public.profiles p where not p.removed;
  end if;
  return null;
exception
  when others then return null; -- never keep someone on the team over a ping
end;
$$;

revoke all on function public.ig_team_live() from anon, public, authenticated;

drop trigger if exists ig_team_live on public.profiles;
create trigger ig_team_live
  after update of is_admin, removed on public.profiles
  for each row when (new.is_admin <> old.is_admin or new.removed <> old.removed) execute function public.ig_team_live();

/* -------------------------------- covers -------------------------------- */

-- 8 MB: one real cover was over the 3 MB of 0005.
update storage.buckets set file_size_limit = 8388608 where id = 'ig-thumbs';

commit;
