-- Infin8 OS: live documents and live sync (Supabase Realtime).
--
-- Two kinds of private Realtime channels, both checked by `live_access`:
--
--   * `doc:<owner id>:<doc id>`  people with that document open. Whoever can read
--                    the document may join, see who is there and receive the typing;
--                    only its owner and the space's editors may send any.
--   * `user:<account id>`  one per account, only for that account. The database
--                    sends it a small "something changed" ping (no content), and
--                    the app then downloads the change right away instead of at
--                    the next minute's check. Nobody can send to it from a device.
--
-- The pings come from triggers on `records` and `space_members`, so they also
-- cover changes made by older app versions. A ping that fails never fails the
-- save it belongs to.
--
-- Additive: older app versions keep working unchanged. The `realtime` schema
-- belongs to Supabase, so everything here except the two policies is in `public`.

begin;

/* -------------------------------- access -------------------------------- */

-- May the signed-in account join a channel (or, with p_write, send to it)?
create or replace function public.live_access(p_topic text, p_write boolean)
returns boolean
language plpgsql
stable
security definer
set search_path = ''
as $$
declare
  uid uuid := (select auth.uid());
  part text[] := string_to_array(p_topic, ':');
  o uuid;
  sp text;
begin
  if uid is null or part is null then
    return false;
  end if;
  if part[1] = 'user' and cardinality(part) = 2 then
    return not p_write and part[2] = uid::text;
  end if;
  if part[1] = 'doc' and cardinality(part) = 3 then
    begin
      o := part[2]::uuid;
    exception
      when invalid_text_representation then return false;
    end;
    -- Your own document (it may not have been uploaded yet).
    if o = uid then
      return true;
    end if;
    -- A teammate's: only a document of that owner, in a space they shared with you.
    select r.space_id into sp
    from public.records r
    where r.user_id = o and r.kind = 'doc' and r.id = part[3] and not r.deleted;
    if sp is null then
      return false;
    end if;
    return case when p_write then public.can_edit(o, sp) else public.is_member(o, sp) end;
  end if;
  return false;
end;
$$;

revoke all on function public.live_access(text, boolean) from anon, public;
grant execute on function public.live_access(text, boolean) to authenticated;

drop policy if exists "Live: receive" on realtime.messages;
drop policy if exists "Live: send" on realtime.messages;

create policy "Live: receive" on realtime.messages for select to authenticated
  using (extension in ('broadcast', 'presence') and public.live_access((select realtime.topic()), false));

-- Typing: editors only. Being seen as present: anyone who may open the document.
create policy "Live: send" on realtime.messages for insert to authenticated
  with check (
    (extension = 'broadcast' and public.live_access((select realtime.topic()), true))
    or (extension = 'presence' and (select realtime.topic()) like 'doc:%' and public.live_access((select realtime.topic()), false))
  );

/* --------------------------------- pings -------------------------------- */

-- Tells one account's open apps that something changed. `k`:
--   rows    download new rows
--   left    rows left a space: also drop copies of what is no longer there
--   shares  which spaces are shared changed
-- `from` is the device that made the change (its own ping is ignored there).
-- Once per account and kind in a transaction, however many rows it writes.
create or replace function public.live_ping(p_user uuid, p_kind text)
returns void
language plpgsql
security definer
set search_path = ''
as $$
declare
  done text := coalesce(current_setting('infin8.live_pinged', true), '');
  tag text := p_kind || ':' || p_user::text;
  device text;
begin
  if position(tag in done) > 0 then
    return;
  end if;
  perform set_config('infin8.live_pinged', done || ' ' || tag, true);
  device := nullif(current_setting('request.headers', true), '')::json ->> 'x-device';
  perform realtime.send(jsonb_build_object('k', p_kind, 'from', left(device, 40)), 'changed', 'user:' || p_user::text, true);
exception
  when others then return; -- the app still checks every minute
end;
$$;

-- Only the triggers call it.
revoke all on function public.live_ping(uuid, text) from anon, public, authenticated;

create or replace function public.records_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
declare
  was text := case when tg_op = 'UPDATE' then old.space_id end;
  m record;
begin
  perform public.live_ping(new.user_id, 'rows');
  if new.kind in ('space', 'folder', 'doc', 'content') and new.space_id is not null then
    for m in
      select s.member_id, s.space_id from public.space_members s
      where s.owner_id = new.user_id and s.space_id in (new.space_id, coalesce(was, new.space_id))
    loop
      perform public.live_ping(m.member_id, case when new.deleted or m.space_id <> new.space_id then 'left' else 'rows' end);
    end loop;
  end if;
  return null;
exception
  when others then return null; -- never fail a save over a ping
end;
$$;

revoke all on function public.records_live() from anon, public, authenticated;

drop trigger if exists records_live on public.records;
create trigger records_live
  after insert or update on public.records
  for each row execute function public.records_live();

create or replace function public.space_members_live()
returns trigger
language plpgsql
security definer
set search_path = ''
as $$
begin
  perform public.live_ping(coalesce(new.member_id, old.member_id), 'shares');
  perform public.live_ping(coalesce(new.owner_id, old.owner_id), 'shares');
  return null;
exception
  when others then return null;
end;
$$;

revoke all on function public.space_members_live() from anon, public, authenticated;

drop trigger if exists space_members_live on public.space_members;
create trigger space_members_live
  after insert or update or delete on public.space_members
  for each row execute function public.space_members_live();

commit;
