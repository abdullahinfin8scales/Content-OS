-- Infin8 OS: team accounts and shared spaces.
--
-- * profiles       one row per account (name, email); the first account is the
--                  admin, the only one who can invite people (Edge Function `invite`).
-- * space_members  a space shared by its owner with a teammate, as editor or viewer.
-- * records.space_id  the space a row belongs to, set by the server (never trusted
--                  from a device): a space is its own space; folders and docs use
--                  data.spaceId; a doc's content follows its doc. Deleted markers
--                  keep the space they had, so teammates also receive deletions.
--
-- Row-level security: you read your own rows plus every row of a space shared with
-- you; editors may add and change folders, docs and content there (rows stay under
-- the space owner, and only the owner deletes for good). The space itself,
-- custom platforms and every personal kind stay owner-only.
--
-- Sync: `push_changes` / `pull_changes` replace `push_records` / `pull_records`
-- for app versions with teams; the old two stay unchanged for app versions still
-- open on other devices. `push_changes` works out whose row a change belongs to
-- (the owner of its space, or of the row already stored), so a device never sends
-- owners. `pull_space` downloads a space when it is shared with you;
-- `space_index` lists what a shared space holds, so a device can drop copies of
-- rows that left it.
--
-- Apply this before deploying the app version that calls the new functions.

begin;

/* ------------------------------- profiles ------------------------------- */

create table if not exists public.profiles (
  id uuid primary key references auth.users (id) on delete cascade,
  email text not null default '',
  name text not null default '' check (char_length(name) <= 80),
  is_admin boolean not null default false,
  -- Taken off the team by the admin: can't sign in, shares removed, data kept.
  removed boolean not null default false,
  created_at timestamptz not null default now()
);

alter table public.profiles enable row level security;

drop policy if exists "Team: read" on public.profiles;
drop policy if exists "Own profile: change" on public.profiles;
-- Sign-up is closed: every account is a teammate, so everyone may see the team list.
create policy "Team: read" on public.profiles for select to authenticated using (true);
create policy "Own profile: change" on public.profiles for update to authenticated
  using (id = (select auth.uid())) with check (id = (select auth.uid()));

revoke all on table public.profiles from anon, public, authenticated;
grant select on table public.profiles to authenticated;
grant update (name) on table public.profiles to authenticated;

create or replace function public.profiles_from_user()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  insert into public.profiles (id, email, name)
  values (new.id, coalesce(new.email, ''), left(coalesce(new.raw_user_meta_data ->> 'name', ''), 80))
  on conflict (id) do update set email = excluded.email;
  return new;
end;
$$;

drop trigger if exists profiles_from_user on auth.users;
create trigger profiles_from_user
  after insert or update of email on auth.users
  for each row execute function public.profiles_from_user();

insert into public.profiles (id, email, name)
select u.id, coalesce(u.email, ''), left(coalesce(u.raw_user_meta_data ->> 'name', ''), 80)
from auth.users u
on conflict (id) do nothing;

-- The first account is the admin (only set when there is none yet).
update public.profiles set is_admin = true
where id = (select u.id from auth.users u order by u.created_at limit 1)
  and not exists (select 1 from public.profiles p where p.is_admin);

/* ----------------------------- space_members ---------------------------- */

create table if not exists public.space_members (
  owner_id uuid not null references auth.users (id) on delete cascade,
  space_id text not null,
  member_id uuid not null references auth.users (id) on delete cascade,
  role text not null check (role in ('editor', 'viewer')),
  created_at timestamptz not null default now(),
  primary key (owner_id, space_id, member_id),
  constraint space_members_not_self check (owner_id <> member_id)
);

create index if not exists space_members_member_idx on public.space_members (member_id);

alter table public.space_members enable row level security;

drop policy if exists "Shares: read" on public.space_members;
drop policy if exists "Shares: add" on public.space_members;
drop policy if exists "Shares: change" on public.space_members;
drop policy if exists "Shares: remove" on public.space_members;

create policy "Shares: read" on public.space_members for select to authenticated
  using (owner_id = (select auth.uid()) or member_id = (select auth.uid()));
-- Only a space's owner shares it, only a live space, only with a current teammate.
create policy "Shares: add" on public.space_members for insert to authenticated
  with check (
    owner_id = (select auth.uid())
    -- Qualified: records has a space_id column of its own.
    and exists (
      select 1 from public.records r
      where r.user_id = (select auth.uid()) and r.kind = 'space' and r.id = space_members.space_id and not r.deleted
    )
    and exists (select 1 from public.profiles p where p.id = space_members.member_id and not p.removed)
  );
create policy "Shares: change" on public.space_members for update to authenticated
  using (owner_id = (select auth.uid())) with check (owner_id = (select auth.uid()));
-- The owner stops sharing, or the teammate leaves.
create policy "Shares: remove" on public.space_members for delete to authenticated
  using (owner_id = (select auth.uid()) or member_id = (select auth.uid()));

revoke all on table public.space_members from anon, public, authenticated;
grant select, insert, delete on table public.space_members to authenticated;
grant update (role) on table public.space_members to authenticated;

create or replace function public.is_member(p_owner uuid, p_space text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.space_members m
    where m.owner_id = p_owner and m.space_id = p_space and m.member_id = (select auth.uid())
  );
$$;

create or replace function public.can_edit(p_owner uuid, p_space text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.space_members m
    where m.owner_id = p_owner and m.space_id = p_space and m.member_id = (select auth.uid()) and m.role = 'editor'
  );
$$;

revoke all on function public.is_member(uuid, text) from anon, public;
revoke all on function public.can_edit(uuid, text) from anon, public;
grant execute on function public.is_member(uuid, text) to authenticated;
grant execute on function public.can_edit(uuid, text) to authenticated;

/* --------------------------- records.space_id --------------------------- */

alter table public.records add column if not exists space_id text;

-- Fill it in for existing rows without touching server_updated_at, so devices
-- don't download everything again.
alter table public.records disable trigger records_stamp;
update public.records
set space_id = case when kind = 'space' then id else data ->> 'spaceId' end
where kind in ('space', 'folder', 'doc') and data is not null;
update public.records c
set space_id = d.space_id
from public.records d
where c.kind = 'content' and d.user_id = c.user_id and d.kind = 'doc' and d.id = c.id;
alter table public.records enable trigger records_stamp;

create index if not exists records_space_idx on public.records (user_id, space_id) where space_id is not null;
create index if not exists records_changes_idx on public.records (server_updated_at, user_id, kind, id);

create or replace function public.records_space()
returns trigger
language plpgsql
set search_path = ''
as $$
begin
  if new.kind = 'space' then
    new.space_id := new.id;
  elsif new.kind in ('folder', 'doc') then
    if new.data is not null then
      new.space_id := new.data ->> 'spaceId';
    elsif tg_op = 'UPDATE' then
      new.space_id := old.space_id;
    else
      new.space_id := null;
    end if;
  elsif new.kind = 'content' then
    -- Runs as the writer: a teammate only finds a doc they can see.
    select r.space_id into new.space_id
    from public.records r
    where r.user_id = new.user_id and r.kind = 'doc' and r.id = new.id;
    if new.space_id is null and tg_op = 'UPDATE' then
      new.space_id := old.space_id;
    end if;
  else
    new.space_id := null;
  end if;
  return new;
end;
$$;

drop trigger if exists records_space on public.records;
create trigger records_space
  before insert or update on public.records
  for each row execute function public.records_space();

-- A doc's content follows the doc to its space (and gets restamped, so teammates
-- of the new space download it); a space deleted for good stops being shared.
create or replace function public.records_follow()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  if new.kind = 'doc' and (tg_op = 'INSERT' or new.space_id is distinct from old.space_id) then
    update public.records
    set space_id = new.space_id
    where user_id = new.user_id and kind = 'content' and id = new.id and space_id is distinct from new.space_id;
  elsif new.kind = 'space' and new.deleted then
    delete from public.space_members where owner_id = new.user_id and space_id = new.id;
  end if;
  return null;
end;
$$;

drop trigger if exists records_follow on public.records;
create trigger records_follow
  after insert or update on public.records
  for each row execute function public.records_follow();

/* ------------------------- records: access rules ------------------------ */

drop policy if exists "Own records: read" on public.records;
drop policy if exists "Own records: add" on public.records;
drop policy if exists "Own records: change" on public.records;
drop policy if exists "Own records: remove" on public.records;
drop policy if exists "Records: read" on public.records;
drop policy if exists "Records: add" on public.records;
drop policy if exists "Records: change" on public.records;
drop policy if exists "Records: remove" on public.records;

create policy "Records: read" on public.records for select to authenticated using (
  user_id = (select auth.uid())
  or (kind in ('space', 'folder', 'doc', 'content') and space_id is not null and public.is_member(user_id, space_id))
);
create policy "Records: add" on public.records for insert to authenticated with check (
  user_id = (select auth.uid())
  or (kind in ('folder', 'doc', 'content') and not deleted and public.can_edit(user_id, space_id))
);
create policy "Records: change" on public.records for update to authenticated
  using (
    user_id = (select auth.uid())
    or (kind in ('folder', 'doc', 'content') and public.can_edit(user_id, space_id))
  )
  with check (
    user_id = (select auth.uid())
    or (kind in ('folder', 'doc', 'content') and not deleted and public.can_edit(user_id, space_id))
  );
create policy "Records: remove" on public.records for delete to authenticated using (user_id = (select auth.uid()));

/* --------------------------------- sync --------------------------------- */

-- Upload a batch of changes. Each change goes to the row it belongs to: your own,
-- or the owner's when it is in a space shared with you. A change only replaces
-- the stored row when it is at least as new.
-- Returns { kept: rows the server kept because they were newer,
--           refused: [{ kind, id, reason, row }] changes not allowed (row: the
--           stored row you can see, if any, so the device can take it back) }.
create or replace function public.push_changes(changes jsonb)
returns jsonb
language plpgsql
security invoker
set search_path = ''
as $$
declare
  uid uuid := auth.uid();
  c record;
  o uuid;
  o_row uuid;
  o_space uuid;
  n integer;
  cur public.records;
  kept jsonb := '[]'::jsonb;
  refused jsonb := '[]'::jsonb;
  -- Docs refused in this batch: their content is refused with them.
  blocked text[] := '{}';
begin
  if uid is null then
    raise exception 'Not signed in' using errcode = '28000';
  end if;
  if jsonb_typeof(changes) is distinct from 'array' then
    raise exception 'changes must be a JSON array' using errcode = '22023';
  end if;

  -- Spaces before folders before docs before content, so a new doc's content
  -- finds its doc.
  for c in
    select * from (
      select distinct on (x.kind, x.id)
        x.kind, x.id,
        case when coalesce(x.deleted, false) then null else x.data end as data,
        coalesce(x.deleted, false) as deleted, x.updated_at
      from jsonb_to_recordset(changes) as x(kind text, id text, data jsonb, deleted boolean, updated_at bigint)
      order by x.kind, x.id, x.updated_at desc
    ) s
    order by case s.kind when 'space' then 0 when 'folder' then 1 when 'doc' then 2 when 'content' then 3 else 4 end, s.kind, s.id
  loop
    o := uid;
    if c.kind = 'content' and c.id = any (blocked) then
      refused := refused || jsonb_build_object('kind', c.kind, 'id', c.id, 'reason', 'access', 'row', null);
      continue;
    end if;
    if c.kind in ('folder', 'doc', 'content') then
      o_row := null;
      o_space := null;
      select r.user_id into o_row from public.records r
      where r.kind = c.kind and r.id = c.id
      order by (r.user_id = uid) desc limit 1;
      if c.kind = 'content' then
        select r.user_id into o_space from public.records r
        where r.kind = 'doc' and r.id = c.id
        order by (r.user_id = uid) desc limit 1;
      elsif c.data is not null then
        select r.user_id into o_space from public.records r
        where r.kind = 'space' and r.id = c.data ->> 'spaceId'
        order by (r.user_id = uid) desc limit 1;
      end if;
      if o_row is not null and o_space is not null and o_row <> o_space then
        -- Moved into a space with a different owner: not allowed.
        select * into cur from public.records r where r.user_id = o_row and r.kind = c.kind and r.id = c.id;
        refused := refused || jsonb_build_object('kind', c.kind, 'id', c.id, 'reason', 'owner', 'row', case when found then to_jsonb(cur) end);
        if c.kind = 'doc' then blocked := blocked || c.id; end if;
        continue;
      end if;
      o := coalesce(o_row, o_space, uid);
    end if;

    begin
      insert into public.records as r (user_id, kind, id, data, deleted, updated_at)
      values (o, c.kind, c.id, c.data, c.deleted, c.updated_at)
      on conflict (user_id, kind, id) do update
        set data = excluded.data, deleted = excluded.deleted, updated_at = excluded.updated_at
        where r.updated_at <= excluded.updated_at;
      get diagnostics n = row_count;
    exception
      when insufficient_privilege then n := -1; -- row-level security: no edit access
      when check_violation or not_null_violation or invalid_text_representation
        or string_data_right_truncation or program_limit_exceeded then n := -2; -- e.g. a kind the server doesn't know yet
    end;

    if n = 0 then
      select * into cur from public.records r where r.user_id = o and r.kind = c.kind and r.id = c.id;
      if found then kept := kept || to_jsonb(cur); end if;
    elsif n < 0 then
      select * into cur from public.records r where r.user_id = o and r.kind = c.kind and r.id = c.id;
      refused := refused || jsonb_build_object(
        'kind', c.kind, 'id', c.id, 'reason', case when n = -1 then 'access' else 'invalid' end,
        'row', case when found then to_jsonb(cur) end);
      if c.kind = 'doc' then blocked := blocked || c.id; end if;
    end if;
  end loop;

  return jsonb_build_object('kept', kept, 'refused', refused);
end;
$$;

-- Download every row you can see (yours and your shared spaces') changed after a
-- point, oldest first, a page at a time.
create or replace function public.pull_changes(
  since timestamptz,
  after_owner uuid default null,
  after_kind text default '',
  after_id text default '',
  page_size integer default 500
)
returns setof public.records
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.records
  where (server_updated_at, user_id, kind, id)
      > (since, coalesce(after_owner, '00000000-0000-0000-0000-000000000000'::uuid), after_kind, after_id)
  order by server_updated_at, user_id, kind, id
  limit least(greatest(page_size, 1), 1000);
$$;

-- Everything in a space shared with you, to download it when it is first shared.
create or replace function public.pull_space(p_owner uuid, p_space text)
returns setof public.records
language sql
stable
security invoker
set search_path = ''
as $$
  select * from public.records
  where user_id = p_owner and space_id = p_space and not deleted;
$$;

-- What a shared space holds now (no data), so a device can drop copies of rows
-- that left it.
create or replace function public.space_index(p_owner uuid, p_space text)
returns table (kind text, id text)
language sql
stable
security invoker
set search_path = ''
as $$
  select r.kind, r.id from public.records r
  where r.user_id = p_owner and r.space_id = p_space and not r.deleted;
$$;

revoke all on function public.push_changes(jsonb) from anon, public;
revoke all on function public.pull_changes(timestamptz, uuid, text, text, integer) from anon, public;
revoke all on function public.pull_space(uuid, text) from anon, public;
revoke all on function public.space_index(uuid, text) from anon, public;
grant execute on function public.push_changes(jsonb) to authenticated;
grant execute on function public.pull_changes(timestamptz, uuid, text, text, integer) to authenticated;
grant execute on function public.pull_space(uuid, text) to authenticated;
grant execute on function public.space_index(uuid, text) to authenticated;

commit;
