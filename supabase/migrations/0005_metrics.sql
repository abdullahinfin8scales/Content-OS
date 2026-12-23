-- Infin8 OS: Instagram posts and their numbers (the metrics center).
--
-- * ig_accounts    the Instagram account each person connected, and how its last
--                  update went. No token here: that is in Supabase Vault.
-- * ig_posts       every post, with its latest numbers and when to read it next.
-- * ig_post_stats  a post's numbers over time (one row each time they changed).
-- * ig_followers   the follower count, one row a day.
--
-- Nobody writes these from a device: only the Edge Function `instagram` does
-- (service role). Row-level security: you read your own; a teammate reads a post
-- and its history only while a document in a space you shared with them carries
-- that post's link (`postUrl`), you put it there yourself (`records.post_code`),
-- and the document isn't deleted or in the trash. Accounts and followers are
-- never shared.
--
-- The Instagram token is kept in Vault (secret `instagram_token:<owner id>`)
-- behind `ig_token_get` / `ig_token_set` / `ig_token_delete`, and goes away with
-- the account row. Vault, the schedule and the storage bucket are not in the
-- nightly export: after a restore into a new project, run this file again (with
-- that project's address in the schedule at the end) and connect Instagram again.
--
-- The schedule: every hour, pg_cron calls the Edge Function with a random secret
-- (`job_secret`, made here, never shown), which can only start an update.
--   stop it:   select cron.unschedule('instagram-sync');
--   check it:  select * from net._http_response order by created desc;  (kept 6 hours)
--
-- Additive: older app versions keep working unchanged. Safe to run twice.
-- Apply this before deploying the `instagram` function and the app version that uses it.

begin;

/* -------------------------------- tables -------------------------------- */

create table if not exists public.ig_accounts (
  owner_id uuid primary key references auth.users (id) on delete cascade,
  ig_id text not null,
  username text,
  name text,
  followers integer,
  media_count integer,
  status text not null default 'connected' check (status in ('connected', 'needs_token', 'no_permission', 'disconnected')),
  status_note text,
  token_kind text check (token_kind in ('unified', 'instagram')),
  token_set_at timestamptz,
  -- Null: the token never expires.
  token_expires_at timestamptz,
  connected_at timestamptz,
  last_synced_at timestamptz,
  -- When ALL posts were last listed, not only the newest page.
  last_listed_at timestamptz,
  -- Where that list goes on, when there were too many posts for one update.
  list_after text,
  -- An update is running since; see ig_claim_sync.
  syncing_since timestamptz
);

-- Posts and follower counts belong to the account row: "Erase" deletes it, and an
-- update that is still going then can't write anything back.
create table if not exists public.ig_posts (
  owner_id uuid not null references public.ig_accounts (owner_id) on delete cascade,
  id text not null,
  shortcode text not null,
  permalink text not null,
  kind text not null check (kind in ('reel', 'video', 'image', 'carousel')),
  caption text not null default '',
  posted_at timestamptz not null,
  -- Our own copy of the cover, in the `ig-thumbs` bucket.
  thumb_path text,
  -- No longer on Instagram; the last numbers are kept.
  gone boolean not null default false,
  -- Null: Instagram gives no number (never 0, which is a real value).
  views bigint,
  reach bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saves bigint,
  reposts bigint,
  follows bigint,
  profile_visits bigint,
  avg_watch_ms bigint,
  total_watch_ms bigint,
  skip_rate real,
  note text check (note in ('before_professional', 'unavailable')),
  stats_at timestamptz,
  next_sync_at timestamptz not null default now(),
  created_at timestamptz not null default now(),
  primary key (owner_id, id)
);

create index if not exists ig_posts_newest_idx on public.ig_posts (owner_id, posted_at desc);
create index if not exists ig_posts_due_idx on public.ig_posts (owner_id, next_sync_at);
create index if not exists ig_posts_shortcode_idx on public.ig_posts (owner_id, shortcode);

create table if not exists public.ig_post_stats (
  owner_id uuid not null,
  post_id text not null,
  at timestamptz not null default now(),
  views bigint,
  reach bigint,
  likes bigint,
  comments bigint,
  shares bigint,
  saves bigint,
  avg_watch_ms bigint,
  total_watch_ms bigint,
  primary key (owner_id, post_id, at),
  foreign key (owner_id, post_id) references public.ig_posts (owner_id, id) on delete cascade
);

create table if not exists public.ig_followers (
  owner_id uuid not null references public.ig_accounts (owner_id) on delete cascade,
  day date not null,
  followers integer,
  primary key (owner_id, day)
);

/* ------------------- which posts a document links to -------------------- */

-- The post's code in an Instagram link, or null when it isn't a link to a post:
-- instagram.com/p/<code>, /reel/<code>, /reels/<code>, /tv/<code>, with or without
-- https://, www. or m., a username before it, and anything after the code.
-- The same rule as `instagramShortcode` in src/metrics/numbers.ts; change both together.
--
-- It runs when a document's link is saved (`records_post_code` below), so it must
-- never fail: it looks at the first 300 characters only, a code has at most 64,
-- and everyone may run it (a save by an account that may not would be refused).
create or replace function public.ig_shortcode(url text)
returns text
language plpgsql
immutable
strict
parallel safe
set search_path = ''
as $$
declare
  -- What JavaScript calls a space (trim() and \s).
  blank constant text := E' \t\n\u000b\f\r\u00a0\u1680\u2000\u2001\u2002\u2003\u2004\u2005\u2006\u2007\u2008\u2009\u200a\u2028\u2029\u202f\u205f\u3000\ufeff';
  m text[];
begin
  -- m = [the username, if any; p, reel, reels or tv; the code]. "C": plain A-Z rules,
  -- so the answer never depends on the database's language. No {1,64} here: counted
  -- repeats make the match ten times slower.
  m := regexp_match(
    left(btrim(url, blank), 300) collate "C",
    '^(?:(?:https?:)?//)?(?:(?:www|m)\.)?(?:instagram\.com|instagr\.am)/(?:([a-z0-9._]+)/)?(p|reels?|tv)/([a-z0-9_-]+)(?:[/?#' || blank || ']|$)',
    'i'
  );
  if length(m[1]) > 64 or length(m[3]) > 64
    -- Instagram's own pages, not a username: what follows is not a post's code.
    or lower(m[1]) in ('share', 'stories', 'explore')
    -- instagram.com/reels/audio/<number> is a sound's page.
    or (lower(m[2]) = 'reels' and m[3] = 'audio') then
    return null;
  end if;
  return m[3];
end;
$$;

grant execute on function public.ig_shortcode(text) to public;

-- `records.post_code`: the post whose link the OWNER put on the document. Only that
-- one opens its numbers to teammates. Anyone can copy the link of a public post,
-- so an editor's own link must not: they could read the numbers of any post.
-- An editor who changes the link closes it for the team; putting the owner's link
-- back opens it again.
-- `records.post_others`: the links teammates put there. A device saves whole
-- documents, so the owner's may send an editor's link back without the owner
-- having touched it. Such a link never counts as the owner's, until the owner has
-- taken it off or put another one there.
-- Both are set by the server, never by a device.
-- Accepted gap: an owner with two devices, one saving a copy from before the editor's
-- link and then the other one a copy with it, still confirms that link.
do $$
begin
  if not exists (
    select 1 from information_schema.columns
    where table_schema = 'public' and table_name = 'records' and column_name = 'post_code'
  ) then
    alter table public.records add column post_code text, add column post_others text[];
    -- Links from before this column count as the owner's. Without a new stamp or a
    -- ping, so devices don't download everything again.
    alter table public.records disable trigger user;
    update public.records set post_code = public.ig_shortcode(data ->> 'postUrl')
    where kind = 'doc' and public.ig_shortcode(data ->> 'postUrl') is not null;
    alter table public.records enable trigger user;
  end if;
end;
$$;

create or replace function public.records_post_code()
returns trigger
language plpgsql
set search_path = ''
as $$
declare
  writer uuid := auth.uid();
  code text;
begin
  if writer is null then
    return new; -- the server itself, e.g. a restore: as given
  end if;
  if tg_op = 'UPDATE' then
    new.post_code := old.post_code;
    new.post_others := old.post_others;
  else
    new.post_code := null;
    new.post_others := null;
  end if;
  if new.deleted then
    new.post_code := null;
    new.post_others := null;
    return new;
  end if;
  if tg_op = 'UPDATE' and (new.data ->> 'postUrl') is not distinct from (old.data ->> 'postUrl') then
    return new;
  end if;

  code := public.ig_shortcode(new.data ->> 'postUrl');
  if writer <> new.user_id then
    if code is not null and code <> all (coalesce(new.post_others, '{}')) and code is distinct from new.post_code
      and coalesce(cardinality(new.post_others), 0) <= 100 then
      new.post_others := coalesce(new.post_others, '{}') || code;
    end if;
  elsif code = any (new.post_others) or (code is not null and cardinality(new.post_others) > 100) then
    new.post_code := null; -- a teammate's (or there are too many of them to tell)
  else
    new.post_code := code;
    new.post_others := null;
  end if;
  return new;
end;
$$;

drop trigger if exists records_post_code on public.records;
create trigger records_post_code
  before insert or update on public.records
  for each row when (new.kind = 'doc') execute function public.records_post_code();

-- Row-level security looks at rows, not columns: an editor could give an owner's
-- document another owner, kind or id, which takes it away from them. Devices only
-- ever change these three columns (`push_changes`, `push_records`).
revoke update on table public.records from authenticated;
grant update (data, deleted, updated_at) on table public.records to authenticated;

-- Only linked documents are in it, so other saves don't touch it.
create index if not exists records_post_idx on public.records (user_id, space_id) where post_code is not null;

-- The teammates' posts the signed-in account may see: the ones linked from a live
-- document in a space shared with it (the same rule as `is_member`, for all of
-- its shared spaces at once). The access rules below run this once per query, not
-- once per row, so a long list stays fast.
create or replace function public.ig_shared_posts()
returns table (owner_id uuid, post_id text)
language sql
stable
security definer
set search_path = ''
rows 200
as $$
  select p.owner_id, p.id
  from public.space_members m
  join public.records r on r.user_id = m.owner_id and r.space_id = m.space_id and r.post_code is not null
  join public.ig_posts p on p.owner_id = r.user_id and p.shortcode = r.post_code
  where m.member_id = (select auth.uid())
    and r.kind = 'doc' and not r.deleted and (r.data ->> 'deletedAt') is null
    -- Still the link it carries.
    and public.ig_shortcode(r.data ->> 'postUrl') = r.post_code;
$$;

revoke all on function public.ig_shared_posts() from anon, public;
grant execute on function public.ig_shared_posts() to authenticated;

/* ----------------------------- access rules ----------------------------- */

alter table public.ig_accounts enable row level security;
alter table public.ig_posts enable row level security;
alter table public.ig_post_stats enable row level security;
alter table public.ig_followers enable row level security;

drop policy if exists "Instagram account: read" on public.ig_accounts;
drop policy if exists "Instagram posts: read" on public.ig_posts;
drop policy if exists "Instagram history: read" on public.ig_post_stats;
drop policy if exists "Instagram followers: read" on public.ig_followers;

create policy "Instagram account: read" on public.ig_accounts for select to authenticated
  using (owner_id = (select auth.uid()));
create policy "Instagram posts: read" on public.ig_posts for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (owner_id, id) in (select s.owner_id, s.post_id from public.ig_shared_posts() s)
  );
create policy "Instagram history: read" on public.ig_post_stats for select to authenticated
  using (
    owner_id = (select auth.uid())
    or (owner_id, post_id) in (select s.owner_id, s.post_id from public.ig_shared_posts() s)
  );
create policy "Instagram followers: read" on public.ig_followers for select to authenticated
  using (owner_id = (select auth.uid()));

-- New tables here are open to `anon` and `authenticated` by default.
revoke all on table public.ig_accounts, public.ig_posts, public.ig_post_stats, public.ig_followers from anon, public, authenticated;
grant select on table public.ig_accounts, public.ig_posts, public.ig_post_stats, public.ig_followers to authenticated;
grant select, insert, update, delete on table public.ig_accounts, public.ig_posts, public.ig_post_stats, public.ig_followers to service_role;

/* ------------------------------- the token ------------------------------ */

-- Server only. Besides the revokes below, each function refuses the app's own
-- roles itself: a database restored from the export gets the open defaults back.
create or replace function public.ig_token_get(p_owner uuid)
returns text
language plpgsql
stable
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  return (select s.decrypted_secret from vault.decrypted_secrets s where s.name = 'instagram_token:' || p_owner::text);
end;
$$;

create or replace function public.ig_token_set(p_owner uuid, p_token text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  secret_name text := 'instagram_token:' || p_owner::text;
  sid uuid;
begin
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  if p_owner is null or coalesce(p_token, '') = '' then
    raise exception 'An owner and a token are needed' using errcode = '22023';
  end if;
  select s.id into sid from vault.secrets s where s.name = secret_name;
  if sid is null then
    perform vault.create_secret(p_token, secret_name, 'Instagram token, written by the instagram function');
  else
    perform vault.update_secret(sid, p_token);
  end if;
end;
$$;

create or replace function public.ig_token_delete(p_owner uuid)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  delete from vault.secrets s where s.name = 'instagram_token:' || p_owner::text;
end;
$$;

revoke all on function public.ig_token_get(uuid) from anon, public, authenticated;
revoke all on function public.ig_token_set(uuid, text) from anon, public, authenticated;
revoke all on function public.ig_token_delete(uuid) from anon, public, authenticated;
grant execute on function public.ig_token_get(uuid) to service_role;
grant execute on function public.ig_token_set(uuid, text) to service_role;
grant execute on function public.ig_token_delete(uuid) to service_role;

-- The token goes when the Instagram account row goes, and when the person's whole
-- account does (`profiles` covers a token saved without an account row).
create or replace function public.ig_forget_token()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  gone text := to_jsonb(old) ->> case when tg_table_name = 'profiles' then 'id' else 'owner_id' end;
begin
  delete from vault.secrets s where s.name = 'instagram_token:' || gone;
  return null;
exception
  when others then
    -- Vault trouble must not keep an account from being deleted.
    raise warning 'The Instagram token of % could not be deleted: %', gone, sqlerrm;
    return null;
end;
$$;

revoke all on function public.ig_forget_token() from anon, public, authenticated;

drop trigger if exists ig_forget_token on public.ig_accounts;
create trigger ig_forget_token
  after delete on public.ig_accounts
  for each row execute function public.ig_forget_token();

drop trigger if exists ig_forget_token on public.profiles;
create trigger ig_forget_token
  after delete on public.profiles
  for each row execute function public.ig_forget_token();

-- Taken off the team: their Instagram is disconnected (the hourly update would go on
-- using their token, and they could no longer stop it). Their numbers are kept,
-- like the rest of their data.
create or replace function public.ig_member_removed()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  update public.ig_accounts
  set status = 'disconnected', status_note = null, token_set_at = null, token_expires_at = null, syncing_since = null
  where owner_id = new.id;
  begin
    delete from vault.secrets s where s.name = 'instagram_token:' || new.id::text;
  exception
    when others then
      -- Vault trouble must not keep someone on the team.
      raise warning 'The Instagram token of % could not be deleted: %', new.id, sqlerrm;
  end;
  return null;
end;
$$;

revoke all on function public.ig_member_removed() from anon, public, authenticated;

drop trigger if exists ig_member_removed on public.profiles;
create trigger ig_member_removed
  after update of removed on public.profiles
  for each row when (new.removed and not old.removed) execute function public.ig_member_removed();

/* -------------------------------- updates ------------------------------- */

-- One update at a time per account: true when this run may go ahead, false when
-- another one holds it. A run that died lets go after 3 minutes.
create or replace function public.ig_claim_sync(p_owner uuid)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
begin
  if coalesce(current_setting('role', true), 'none') in ('anon', 'authenticated') then
    raise exception 'Not allowed' using errcode = '42501';
  end if;
  update public.ig_accounts a
  set syncing_since = now()
  where a.owner_id = p_owner and (a.syncing_since is null or a.syncing_since < now() - interval '3 minutes');
  return found;
end;
$$;

revoke all on function public.ig_claim_sync(uuid) from anon, public, authenticated;
grant execute on function public.ig_claim_sync(uuid) to service_role;

-- Tells the owner's open apps (live_ping, 0004) that new numbers are in, or that
-- Instagram was connected, stopped or removed. App versions that don't know
-- `metrics` just check for changes.
create or replace function public.ig_accounts_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if tg_op = 'UPDATE' and new.last_synced_at is not distinct from old.last_synced_at and new.status = old.status then
    return null;
  end if;
  perform public.live_ping(coalesce(new.owner_id, old.owner_id), 'metrics');
  return null;
exception
  when others then return null; -- never fail a save over a ping
end;
$$;

revoke all on function public.ig_accounts_live() from anon, public, authenticated;

drop trigger if exists ig_accounts_live on public.ig_accounts;
create trigger ig_accounts_live
  after insert or update or delete on public.ig_accounts
  for each row execute function public.ig_accounts_live();

/* -------------------------------- covers -------------------------------- */

-- Public: the covers are already public on Instagram, and their paths are random.
-- There are no policies on storage.objects for it on purpose: only the service
-- role can add, change or list files.
insert into storage.buckets (id, name, public, file_size_limit, allowed_mime_types)
values ('ig-thumbs', 'ig-thumbs', true, 3145728, array['image/jpeg', 'image/png', 'image/webp'])
on conflict (id) do update
  set public = excluded.public, file_size_limit = excluded.file_size_limit, allowed_mime_types = excluded.allowed_mime_types;

/* ------------------------------- schedule ------------------------------- */

create extension if not exists pg_cron with schema pg_catalog;
grant usage on schema cron to postgres;
grant all privileges on all tables in schema cron to postgres;
create extension if not exists pg_net with schema extensions; -- its functions live in schema `net`

select vault.create_secret(encode(extensions.gen_random_bytes(32), 'hex'), 'job_secret', 'Header x-job-secret for scheduled calls')
where not exists (select 1 from vault.secrets where name = 'job_secret');

create or replace function public.job_secret_ok(p_secret text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from vault.decrypted_secrets s
    where s.name = 'job_secret' and s.decrypted_secret = p_secret
  );
$$;

revoke all on function public.job_secret_ok(text) from anon, public, authenticated;
grant execute on function public.job_secret_ok(text) to service_role;

-- Minute 7 of every hour. The same name replaces the job.
select cron.schedule('instagram-sync', '7 * * * *', $job$
  select net.http_post(
    url := 'https://hflykhxvnrcuuxsvoffg.supabase.co/functions/v1/instagram',
    headers := jsonb_build_object(
      'Content-Type', 'application/json',
      'x-job-secret', (select decrypted_secret from vault.decrypted_secrets where name = 'job_secret')
    ),
    body := '{"action":"sync"}'::jsonb,
    timeout_milliseconds := 10000 -- the default is only 2000
  );
$job$);

commit;
