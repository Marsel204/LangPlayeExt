-- Run once in a Supabase project's SQL editor, or use `supabase db push`.
-- Videos, media, API credentials, and device settings are deliberately absent.
begin;

create table public.learning_sync_heads (
  user_id uuid primary key references auth.users(id) on delete cascade,
  revision bigint not null default 0 check (revision >= 0)
);
create table public.learning_sync_devices (
  user_id uuid not null references auth.users(id) on delete cascade,
  device_id uuid not null,
  last_sequence bigint not null default 0 check (last_sequence >= 0),
  primary key (user_id, device_id)
);
create table public.learning_records (
  user_id uuid not null references auth.users(id) on delete cascade,
  kind text not null check (kind in ('card', 'word', 'grammar', 'history')),
  record_key text not null check (char_length(record_key) between 1 and 128),
  value jsonb,
  deleted boolean not null default false,
  revision bigint not null check (revision > 0),
  primary key (user_id, kind, record_key),
  check ((deleted and value is null) or
    (not deleted and jsonb_typeof(value) = 'object' and octet_length(value::text) <= 262144))
);
create index learning_records_changes on public.learning_records (user_id, revision);

alter table public.learning_sync_heads enable row level security;
alter table public.learning_sync_devices enable row level security;
alter table public.learning_records enable row level security;
create policy own_learning_records on public.learning_records
  for select to authenticated using ((select auth.uid()) = user_id);
-- Only the RPC writes records, so clients cannot forge revisions or ownership.
revoke all on public.learning_sync_heads, public.learning_sync_devices, public.learning_records from public, anon, authenticated;
grant select on public.learning_records to authenticated;

create function public.sync_learning_changes(
  p_device_id uuid, p_sequence bigint, p_cursor bigint, p_changes jsonb
) returns jsonb
language plpgsql security definer set search_path = '' as $$
declare
  owner_id uuid := auth.uid();
  head bigint;
  last_sequence bigint;
  item jsonb;
  payload jsonb;
  record_kind text;
  item_key text;
  is_deleted boolean;
  existing public.learning_records%rowtype;
  rows_out jsonb;
  next_cursor bigint;
  has_more boolean;
begin
  if owner_id is null then raise exception 'Sign in to sync' using errcode = '42501'; end if;
  if p_device_id is null or p_sequence is null or p_cursor is null or
     p_sequence < 0 or p_sequence > 9007199254740991 or p_cursor < 0 or
     jsonb_typeof(p_changes) is distinct from 'array' or jsonb_array_length(p_changes) > 200 then
    raise exception 'Invalid sync request';
  end if;
  insert into public.learning_sync_heads (user_id) values (owner_id) on conflict do nothing;
  -- Serializes a user's changes and reads, including their commit order.
  select revision into head from public.learning_sync_heads where user_id = owner_id for update;
  if p_cursor > head then raise exception 'Invalid sync cursor'; end if;
  insert into public.learning_sync_devices (user_id, device_id) values (owner_id, p_device_id) on conflict do nothing;
  select d.last_sequence into last_sequence from public.learning_sync_devices d
    where user_id = owner_id and device_id = p_device_id;
  if p_sequence > last_sequence + 1 or (p_sequence > last_sequence and jsonb_array_length(p_changes) = 0) then
    raise exception 'Invalid device sequence';
  end if;
  -- A retry after a lost response must not replay edits over a newer device.
  if p_sequence = last_sequence + 1 then
    for item in select * from jsonb_array_elements(p_changes) loop
      record_kind := item->>'kind'; item_key := item->>'key';
      if jsonb_typeof(item) is distinct from 'object' or
         exists (select 1 from jsonb_object_keys(item) k where k not in ('kind', 'key', 'value', 'deleted')) or
         record_kind is null or record_kind not in ('card', 'word', 'grammar', 'history') or
         item_key is null or char_length(item_key) not between 1 and 128 or
         item_key in ('__proto__', 'constructor', 'prototype') or
         jsonb_typeof(item->'deleted') is distinct from 'boolean' then
        raise exception 'Invalid learning record';
      end if;
      is_deleted := (item->>'deleted')::boolean;
      payload := case when is_deleted then null else item->'value' end;
      if not is_deleted then
        if jsonb_typeof(payload) is distinct from 'object' or octet_length(payload::text) > 262144 then
          raise exception 'Invalid learning payload';
        end if;
        if record_kind = 'word' then
          if char_length(item_key) > 64 or btrim(item_key) <> item_key or item_key ~ '[\r\n]' or
             payload->>'word' is distinct from item_key or payload->>'status' is null or
             payload->>'status' not in ('none','new','learning','known') or
             (select count(*) from jsonb_object_keys(payload)) <> 2 then
            raise exception 'Invalid vocabulary status';
          end if;
        elsif record_kind = 'card' then
          if item_key !~ '^[a-f0-9]{64}$' or jsonb_typeof(payload->'word') is distinct from 'string' or
             coalesce(btrim(payload->>'word'), '') = '' or
             exists (select 1 from jsonb_each(payload) f where
               f.key not in ('word','reading','romaji','meaning','sentence','sentence_en','date') or
               jsonb_typeof(f.value) <> 'string' or char_length(f.value #>> '{}') > 4000) then
            raise exception 'Invalid flashcard';
          end if;
        elsif record_kind = 'grammar' then
          if item_key !~ '^[a-z0-9][a-z0-9_-]{0,63}$' or
             exists (select 1 from jsonb_object_keys(payload) k where k not in ('count','lastSeen','example')) or
             jsonb_typeof(payload->'count') is distinct from 'number' or
             (payload->>'count')::numeric not between 1 and 1000000 or
             (payload->>'count')::numeric <> trunc((payload->>'count')::numeric) or
             jsonb_typeof(payload->'lastSeen') is distinct from 'number' or
             (payload->>'lastSeen')::numeric not between 0 and 9007199254740991 or
             (payload->>'lastSeen')::numeric <> trunc((payload->>'lastSeen')::numeric) or
             jsonb_typeof(payload->'example') is distinct from 'string' or char_length(payload->>'example') > 200 then
            raise exception 'Invalid grammar progress';
          end if;
        else
          if item_key !~ '^[a-f0-9]{64}$' or
             exists (select 1 from jsonb_object_keys(payload) k where k not in ('url','title','word','sentence','position','lastStudied')) or
             jsonb_typeof(payload->'url') is distinct from 'string' or char_length(payload->>'url') > 1024 or
             (payload->>'url') !~ '^https://([a-zA-Z0-9-]+\.)*(youtube\.com|netflix\.com|primevideo\.com|disneyplus\.com|hulu\.com|crunchyroll\.com|vimeo\.com)/' or
             jsonb_typeof(payload->'title') is distinct from 'string' or char_length(payload->>'title') > 300 or
             jsonb_typeof(payload->'word') is distinct from 'string' or char_length(payload->>'word') > 64 or
             jsonb_typeof(payload->'sentence') is distinct from 'string' or char_length(payload->>'sentence') > 4000 or
             jsonb_typeof(payload->'position') is distinct from 'number' or (payload->>'position')::numeric not between 0 and 604800 or
             jsonb_typeof(payload->'lastStudied') is distinct from 'number' or
             (payload->>'lastStudied')::numeric not between 0 and 9007199254740991 then
            raise exception 'Invalid study history';
          end if;
        end if;
      end if;
      select * into existing from public.learning_records
        where user_id = owner_id and kind = record_kind and record_key = item_key;
      -- Preserve the highest encounter count; concurrent encounters are not added twice on retry.
      if record_kind = 'grammar' and not is_deleted and existing.deleted = false then
        payload := jsonb_build_object(
          'count', greatest((payload->>'count')::bigint, (existing.value->>'count')::bigint),
          'lastSeen', greatest((payload->>'lastSeen')::bigint, (existing.value->>'lastSeen')::bigint),
          'example', case when (payload->>'lastSeen')::bigint >= (existing.value->>'lastSeen')::bigint
            then payload->>'example' else existing.value->>'example' end);
      end if;
      if existing.revision is not null and existing.deleted = is_deleted and existing.value is not distinct from payload and
         (is_deleted or payload is not distinct from item->'value') then
        continue;
      end if;
      head := head + 1;
      insert into public.learning_records (user_id, kind, record_key, value, deleted, revision)
        values (owner_id, record_kind, item_key, payload, is_deleted, head)
        on conflict (user_id, kind, record_key) do update
          set value = excluded.value, deleted = excluded.deleted, revision = excluded.revision;
    end loop;
    update public.learning_sync_devices set last_sequence = p_sequence
      where user_id = owner_id and device_id = p_device_id;
    update public.learning_sync_heads set revision = head where user_id = owner_id;
  end if;
  select coalesce(jsonb_agg(jsonb_build_object('kind', kind, 'key', record_key,
      'value', value, 'deleted', deleted, 'revision', revision) order by revision), '[]'::jsonb), max(revision)
    into rows_out, next_cursor from (
      select * from public.learning_records where user_id = owner_id and revision > p_cursor
      order by revision limit 200
    ) page;
  next_cursor := coalesce(next_cursor, head);
  has_more := exists (select 1 from public.learning_records where user_id = owner_id and revision > next_cursor);
  return jsonb_build_object('records', rows_out, 'cursor', next_cursor, 'more', has_more);
end;
$$;
revoke all on function public.sync_learning_changes(uuid, bigint, bigint, jsonb) from public, anon;
grant execute on function public.sync_learning_changes(uuid, bigint, bigint, jsonb) to authenticated;
commit;
