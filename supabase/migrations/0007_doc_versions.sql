-- Infin8 OS: older versions of documents, to go back to.
--
-- The database keeps them, not the devices, so a version exists whoever made the
-- change and whatever app version they had open. Just before a document's text or
-- title changes, the stored one is copied to `doc_versions` when:
--
--   session   someone starts editing it (their first change in 10 minutes), so
--             there is always a copy from before a teammate touched it;
--   loss      a large part of the text disappears in one save;
--   interval  the last copy is more than 10 minutes old;
--   restore   someone is about to put an older version back (`doc_version_keep`).
--
-- Every copy is kept for 7 days. After that, copies made during a session go, and
-- of one person's own sessions only the last of each day stays. Nothing is kept
-- longer than 90 days after a newer copy was made, or beyond 300 per document.
--
-- Pictures sit inside the text as long strings. They are taken out and kept once
-- per document (`doc_version_images`), or every copy would carry them again.
--
-- Who may see and restore versions: the document's owner and the space's editors.
-- Nobody reads the tables directly; the three functions at the end check it.
--
-- Additive: nothing here changes a stored document, and a copy that fails never
-- fails the save it belongs to. Apply it before deploying the app version that
-- shows the versions.

begin;

/* -------------------------------- tables -------------------------------- */

create table if not exists public.doc_versions (
  id bigint generated always as identity primary key,
  owner_id uuid not null references auth.users (id) on delete cascade,
  doc_id text not null,
  title text not null default '',
  -- The text, with "kept:<hash>" where a picture was.
  json jsonb not null,
  images text[] not null default '{}',
  -- When this version was last changed, and by whom (unknown for changes from before this migration).
  edited_at timestamptz not null,
  editor_id uuid references auth.users (id) on delete set null,
  -- When it was copied here, and whose change came next.
  kept_at timestamptz not null default clock_timestamp(),
  kept_by uuid references auth.users (id) on delete set null,
  why text not null check (why in ('session', 'loss', 'interval', 'restore'))
);

create index if not exists doc_versions_doc_idx on public.doc_versions (owner_id, doc_id, kept_at desc, id desc);

create table if not exists public.doc_version_images (
  owner_id uuid not null references auth.users (id) on delete cascade,
  doc_id text not null,
  hash text not null,
  src text not null,
  primary key (owner_id, doc_id, hash)
);

-- When each person last changed a document, and when they started (`since`: their
-- first change after 10 quiet minutes).
create table if not exists public.doc_edits (
  owner_id uuid not null references auth.users (id) on delete cascade,
  doc_id text not null,
  editor_id uuid not null references auth.users (id) on delete cascade,
  since timestamptz not null,
  last_at timestamptz not null,
  primary key (owner_id, doc_id, editor_id)
);

-- Row-level security with no policy: closed to every device, also when a restored
-- export brings Supabase's default grants back.
alter table public.doc_versions enable row level security;
alter table public.doc_version_images enable row level security;
alter table public.doc_edits enable row level security;
revoke all on table public.doc_versions, public.doc_version_images, public.doc_edits from anon, public, authenticated;

/* ------------------------------ keeping one ----------------------------- */

-- Copies the document as it is stored right now. Returns false when there is
-- nothing to keep: an empty document, or the same as the last copy.
create or replace function public.doc_version_store(p_owner uuid, p_doc text, p_why text)
returns boolean
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
  saved_at timestamptz;
  heading text;
  body text;
  part text;
  img text;
  h text;
  hashes text[] := '{}';
  edit public.doc_edits;
  prev public.doc_versions;
begin
  select coalesce(d.data ->> 'title', ''), (c.data -> 'json')::text, c.server_updated_at
  into heading, body, saved_at
  from public.records d
  join public.records c on c.user_id = d.user_id and c.kind = 'content' and c.id = d.id and not c.deleted
  where d.user_id = p_owner and d.kind = 'doc' and d.id = p_doc and not d.deleted;

  if body is null then
    return false;
  end if;
  if heading = '' and position('"type": "text"' in body) = 0 and position('"type": "image"' in body) = 0 then
    return false;
  end if;

  -- Pictures out. In stored JSON a quote inside someone's own words is written \",
  -- so this only finds real `src` values; one that holds a \ itself stays in the text.
  if position('"src": "data:' in body) > 0 then
    for part in select u.p from unnest(string_to_array(body, '"src": "data:')) with ordinality as u (p, n) where u.n > 1 loop
      img := 'data:' || split_part(part, '"', 1);
      continue when position('\' in img) > 0;
      h := encode(sha256(convert_to(img, 'UTF8')), 'hex');
      continue when h = any (hashes);
      hashes := hashes || h;
      insert into public.doc_version_images (owner_id, doc_id, hash, src) values (p_owner, p_doc, h, img) on conflict do nothing;
      body := replace(body, '"src": "' || img || '"', '"src": "kept:' || h || '"');
    end loop;
  end if;

  select * into edit from public.doc_edits e where e.owner_id = p_owner and e.doc_id = p_doc order by e.last_at desc limit 1;
  select * into prev from public.doc_versions v where v.owner_id = p_owner and v.doc_id = p_doc order by v.kept_at desc, v.id desc limit 1;

  if prev.id is not null and prev.title = heading and prev.json = body::jsonb then
    -- Already kept. If only as a copy that goes after a week, keep it for the better reason.
    if prev.why = 'interval' and p_why <> 'interval' then
      update public.doc_versions
      set why = p_why, kept_at = clock_timestamp(), kept_by = who,
          edited_at = coalesce(edit.last_at, saved_at), editor_id = edit.editor_id
      where id = prev.id;
    end if;
    return false;
  end if;

  -- A new title and a big deletion in one save: the title's copy, a moment ago, already has the text.
  if p_why = 'loss' and prev.json = body::jsonb then
    return false;
  end if;

  insert into public.doc_versions (owner_id, doc_id, title, json, images, edited_at, editor_id, kept_by, why)
  values (p_owner, p_doc, heading, body::jsonb, hashes, coalesce(edit.last_at, saved_at), edit.editor_id, who, p_why);

  -- Clear out old copies of this document.
  delete from public.doc_versions v
  using (
    select o.id, o.kept_at, o.why, o.kept_by is not distinct from o.editor_id as own,
      row_number() over (order by o.kept_at desc, o.id desc) as place,
      row_number() over (partition by (o.kept_at at time zone 'UTC')::date order by o.kept_at desc, o.id desc) as of_day
    from public.doc_versions o
    where o.owner_id = p_owner and o.doc_id = p_doc
  ) x
  where v.id = x.id and (
    x.place > 300
    or x.kept_at < now() - interval '90 days'
    or (x.kept_at < now() - interval '7 days' and (x.why = 'interval' or (x.why = 'session' and x.own and x.of_day > 1)))
  );
  if found then
    delete from public.doc_version_images i
    where i.owner_id = p_owner and i.doc_id = p_doc
      and not exists (select 1 from public.doc_versions v where v.owner_id = p_owner and v.doc_id = p_doc and i.hash = any (v.images));
  end if;
  return true;
end;
$$;

-- Only the trigger and `doc_version_keep` call it.
revoke all on function public.doc_version_store(uuid, text, text) from anon, public, authenticated;

-- Before a change is stored, `records` still holds the old text.
create or replace function public.records_versions()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  who uuid := (select auth.uid());
  mine timestamptz;
  kept timestamptz;
  was integer;
  is_now integer;
  why text;
begin
  if new.deleted then
    -- Deleted for good: its versions go too.
    if new.kind = 'doc' then
      delete from public.doc_versions where owner_id = new.user_id and doc_id = new.id;
      delete from public.doc_version_images where owner_id = new.user_id and doc_id = new.id;
      delete from public.doc_edits where owner_id = new.user_id and doc_id = new.id;
    end if;
    return new;
  end if;
  if new.kind = 'content' then
    if old.data -> 'json' is not distinct from new.data -> 'json' then
      return new;
    end if;
    was := coalesce(length(old.data ->> 'json'), 0);
    is_now := coalesce(length(new.data ->> 'json'), 0);
  elsif old.data ->> 'title' is not distinct from new.data ->> 'title' then
    return new;
  end if;

  select e.last_at into mine from public.doc_edits e where e.owner_id = new.user_id and e.doc_id = new.id and e.editor_id = who;
  select max(v.kept_at) into kept from public.doc_versions v where v.owner_id = new.user_id and v.doc_id = new.id;
  if kept is null then
    -- A new document: the first copy waits until it has been written in for 10 minutes too.
    select min(e.since) into kept from public.doc_edits e where e.owner_id = new.user_id and e.doc_id = new.id;
  end if;

  why := case
    when who is not null and (mine is null or mine < now() - interval '10 minutes') then 'session'
    when was - is_now > 300 and is_now < was * 0.6 then 'loss'
    when kept is null or kept < now() - interval '10 minutes' then 'interval'
  end;
  if why is not null then
    perform public.doc_version_store(new.user_id, new.id, why);
  end if;

  if who is not null then
    insert into public.doc_edits as e (owner_id, doc_id, editor_id, since, last_at)
    values (new.user_id, new.id, who, clock_timestamp(), clock_timestamp())
    on conflict (owner_id, doc_id, editor_id) do update
      set since = case when e.last_at < now() - interval '10 minutes' then excluded.since else e.since end, last_at = excluded.last_at;
  end if;
  return new;
exception
  when others then return new; -- never fail a save over a copy of it
end;
$$;

revoke all on function public.records_versions() from anon, public, authenticated;

drop trigger if exists records_versions on public.records;
create trigger records_versions
  before update on public.records
  for each row when (new.kind in ('doc', 'content')) execute function public.records_versions();

/* ------------------------------ for the app ----------------------------- */

-- May the signed-in account change this document (and so see its versions)?
create or replace function public.can_edit_doc(p_owner uuid, p_doc text)
returns boolean
language sql
stable
security definer
set search_path = ''
as $$
  select exists (
    select 1 from public.records r
    where r.user_id = p_owner and r.kind = 'doc' and r.id = p_doc and not r.deleted
      and (p_owner = (select auth.uid()) or public.can_edit(p_owner, r.space_id))
  );
$$;

-- A document's versions, newest first, without their text.
create or replace function public.doc_versions_list(p_owner uuid, p_doc text)
returns table (id bigint, title text, edited_at timestamptz, editor_id uuid, kept_at timestamptz, kept_by uuid, why text)
language sql
stable
security definer
set search_path = ''
as $$
  select v.id, v.title, v.edited_at, v.editor_id, v.kept_at, v.kept_by, v.why
  from public.doc_versions v
  where v.owner_id = p_owner and v.doc_id = p_doc and public.can_edit_doc(p_owner, p_doc)
  order by v.kept_at desc, v.id desc;
$$;

-- One version, whole: { title, json }, pictures back in place. Null when it is gone or not yours to see.
create or replace function public.doc_version_get(p_id bigint)
returns jsonb
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  v public.doc_versions;
  i record;
  body text;
begin
  select * into v from public.doc_versions x where x.id = p_id;
  if v.id is null or not public.can_edit_doc(v.owner_id, v.doc_id) then
    return null;
  end if;
  body := v.json::text;
  for i in
    select m.hash, m.src from public.doc_version_images m
    where m.owner_id = v.owner_id and m.doc_id = v.doc_id and m.hash = any (v.images)
  loop
    body := replace(body, '"src": "kept:' || i.hash || '"', '"src": "' || i.src || '"');
  end loop;
  return jsonb_build_object('title', v.title, 'json', body::jsonb);
end;
$$;

-- Keeps the document as it is stored now, right before an older version is put back.
create or replace function public.doc_version_keep(p_owner uuid, p_doc text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
begin
  if not public.can_edit_doc(p_owner, p_doc) then
    raise exception 'You can’t edit this document' using errcode = '42501';
  end if;
  perform public.doc_version_store(p_owner, p_doc, 'restore');
end;
$$;

revoke all on function public.can_edit_doc(uuid, text) from anon, public;
revoke all on function public.doc_versions_list(uuid, text) from anon, public;
revoke all on function public.doc_version_get(bigint) from anon, public;
revoke all on function public.doc_version_keep(uuid, text) from anon, public;
grant execute on function public.can_edit_doc(uuid, text) to authenticated;
grant execute on function public.doc_versions_list(uuid, text) to authenticated;
grant execute on function public.doc_version_get(bigint) to authenticated;
grant execute on function public.doc_version_keep(uuid, text) to authenticated;

commit;
