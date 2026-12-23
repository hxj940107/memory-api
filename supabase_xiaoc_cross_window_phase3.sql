begin;
set local lock_timeout = '10s';

do $preflight$
begin
  if to_regprocedure('public.xiaoc_memory_initialize_owned_core_snapshot(text,text)') is null
    or to_regprocedure('public.xiaoc_memory_capture_event_verified(text,text,uuid,uuid,jsonb,text,text,jsonb,text)') is null then
    raise exception 'Owned Core and verified event capture foundations are required';
  end if;
end;
$preflight$;

-- Keep slot identity separate from immutable Memory editions. A slot points
-- into the existing supersedes chain, including through manual UI changes.
create table if not exists public.memory_preference_slots (
  user_id text not null,
  slot text not null check (slot in ('address_user', 'address_companion')),
  memory_id uuid not null,
  primary key (user_id, slot),
  unique (user_id, memory_id),
  foreign key (user_id, memory_id) references public.memory_items (user_id, id)
);
alter table public.memory_preference_slots enable row level security;
revoke all on table public.memory_preference_slots from public,anon,authenticated,service_role;

-- Keep the legacy initializer intact for rollback. This path replaces the
-- normal snapshot read with one owner-scoped validation against live PINs.
create or replace function public.xiaoc_memory_sync_owned_core_snapshot(
  p_user_id text, p_conversation_id text, p_refresh boolean
)
returns table (
  owned_core_memory_snapshot text, owned_core_memory_snapshot_hash text,
  owned_core_memory_snapshot_created_at timestamptz, owned_core_memory_source_ids uuid[],
  owned_core_memory_sources jsonb
)
language plpgsql security definer
set search_path = public, extensions, pg_catalog
as $$
declare
  v_old public.conversation_summary%rowtype;
  v_sources jsonb;
  v_body text;
  v_hash text;
  v_ids uuid[];
  v_now timestamptz := statement_timestamp();
  v_changed boolean;
begin
  if p_user_id is distinct from 'user' or nullif(btrim(p_conversation_id), '') is null then
    raise exception 'OWNED_CORE_SCOPE_INVALID';
  end if;
  -- Serialize competing rebuilds for this window; PIN checks use one
  -- statement snapshot and do not lock the user's memory rows.
  perform 1 from public.conversations c
    where c.user_id = p_user_id and c.conversation_id = p_conversation_id
    for no key update;
  if not found then raise exception 'OWNED_CORE_CONVERSATION_NOT_FOUND'; end if;

  select cs.* into v_old from public.conversation_summary cs where cs.conversation_id = p_conversation_id;
  with eligible as materialized (
    select p.ordinal, i.id, i.content_hash, i.canonical_content
    from public.memory_pins p join public.memory_items i
      on i.user_id = p.user_id and i.id = p.memory_id
    where p.user_id = p_user_id and p.scope = 'core' and p.pin_status = 'active'
      and i.lifecycle_status = 'active' and i.resolved_at is null
      and (i.valid_from is null or i.valid_from <= v_now)
      and (i.valid_until is null or i.valid_until >= v_now)
      and (
        (i.origin_system = 'xiaoc_native'
          and i.provenance_status in ('verified_user', 'derived_verified', 'manual_confirmed')
          and i.retrieval_tier is null and i.authority_tier = 'native_verified')
        or (i.origin_system = 'ombre_legacy' and i.provenance_status = 'legacy_unverified'
          and i.retrieval_tier = 'low_authority' and i.authority_tier = 'legacy_limited')
      )
      and not exists (
        select 1 from public.memory_relations r
        where r.user_id = i.user_id and r.to_memory_id = i.id and r.relation_type in ('supersedes', 'revalidates')
      )
  ), manifest as (
    select coalesce(array_agg(id order by ordinal, id), '{}'::uuid[]) as ids,
      coalesce(jsonb_agg(jsonb_build_object('memory_id', id, 'content_hash', content_hash)
        order by ordinal, id), '[]'::jsonb) as sources
    from eligible
  ), check_snapshot as (
    select m.*, (
      v_old.owned_core_memory_snapshot is null or v_old.owned_core_memory_snapshot_hash is null
      or v_old.owned_core_memory_sources is distinct from m.sources
      or v_old.owned_core_memory_source_ids is distinct from m.ids
    ) as stale from manifest m
  )
  select c.ids, c.sources, c.stale, case when c.stale and p_refresh then
    coalesce((select string_agg(canonical_content, E'\n\n---\n\n' order by ordinal, id) from eligible), '')
    else v_old.owned_core_memory_snapshot end
  into v_ids, v_sources, v_changed, v_body from check_snapshot c;

  if v_changed then
    if not coalesce(p_refresh, false) then return; end if;
    v_hash := encode(extensions.digest(convert_to(v_body, 'UTF8'), 'sha256'), 'hex');
    insert into public.conversation_summary (
      conversation_id, owned_core_memory_snapshot, owned_core_memory_snapshot_hash,
      owned_core_memory_snapshot_created_at, owned_core_memory_source_ids, owned_core_memory_sources
    ) values (p_conversation_id, v_body, v_hash, clock_timestamp(), v_ids, v_sources)
    on conflict (conversation_id) do update set
      owned_core_memory_snapshot = excluded.owned_core_memory_snapshot,
      owned_core_memory_snapshot_hash = excluded.owned_core_memory_snapshot_hash,
      owned_core_memory_snapshot_created_at = case
        when conversation_summary.owned_core_memory_snapshot_hash = excluded.owned_core_memory_snapshot_hash
          then conversation_summary.owned_core_memory_snapshot_created_at
        else excluded.owned_core_memory_snapshot_created_at end,
      owned_core_memory_source_ids = excluded.owned_core_memory_source_ids,
      owned_core_memory_sources = excluded.owned_core_memory_sources
    returning * into v_old;
  end if;
  return query select v_old.owned_core_memory_snapshot, v_old.owned_core_memory_snapshot_hash,
    v_old.owned_core_memory_snapshot_created_at, v_old.owned_core_memory_source_ids, v_old.owned_core_memory_sources;
end;
$$;

-- Fingerprint edition IDs and revisions, including tombstones. A new
-- preference without a known target cannot commit against a changed catalog.
create or replace function public.xiaoc_memory_preference_catalog_version(p_user_id text)
returns text language sql stable security invoker
set search_path = public, extensions, pg_catalog
as $$
  select encode(extensions.digest(convert_to(coalesce(
    string_agg(i.id::text || ':' || i.revision || ':' || i.lifecycle_status || ':' || i.content_hash || ':' || coalesce(i.claim_key, ''),
      ',' order by i.id), ''), 'UTF8'), 'sha256'), 'hex')
  from public.memory_items i
  where i.user_id = p_user_id and i.category = 'relationship_preference';
$$;

create or replace function public.xiaoc_memory_preference_catalog(p_user_id text)
returns jsonb language sql stable security definer
set search_path = public, extensions, pg_catalog
as $$
  select jsonb_build_object(
    'version', public.xiaoc_memory_preference_catalog_version(p_user_id),
    'items', coalesce((select jsonb_agg(jsonb_build_object('id', i.id, 'content', left(i.canonical_content, 220),
      'truncated', length(i.canonical_content) > 220)
      order by i.pinned desc, i.updated_at desc, i.id)
      from (
        select m.id, m.canonical_content, m.updated_at, exists (
          select 1 from public.memory_pins p where p.user_id = m.user_id
            and p.memory_id = m.id and p.pin_status = 'active'
        ) as pinned
        from public.memory_items m where m.user_id = p_user_id and m.category = 'relationship_preference'
          and m.lifecycle_status = 'active' and m.resolved_at is null
          and (m.valid_from is null or m.valid_from <= statement_timestamp())
          and (m.valid_until is null or m.valid_until >= statement_timestamp())
          and not exists (
            select 1 from public.memory_relations r where r.user_id = m.user_id
              and r.to_memory_id = m.id and r.relation_type in ('supersedes', 'revalidates')
          )
          and (
            (m.origin_system = 'xiaoc_native' and m.retrieval_tier is null
              and m.provenance_status in ('verified_user', 'manual_confirmed', 'derived_verified')
              and m.authority_tier = 'native_verified')
            or (m.origin_system = 'ombre_legacy' and m.retrieval_tier in ('active_legacy', 'low_authority')
              and m.provenance_status = 'legacy_unverified' and m.authority_tier = 'legacy_limited')
          )
        order by pinned desc, m.updated_at desc, m.id limit 48
      ) i), '[]'::jsonb)
  ) where p_user_id = 'user';
$$;

create or replace function public.xiaoc_memory_capture_current_preference(
  p_user_id text, p_conversation_id text, p_event_start_message_id uuid,
  p_current_message_id uuid, p_sources jsonb, p_canonical_content text,
  p_category text, p_temporal jsonb, p_idempotency_key text, p_preference jsonb
)
returns uuid language plpgsql security definer
set search_path = public, extensions, pg_catalog
as $$
declare
  v_source public.messages%rowtype;
  v_old public.memory_items%rowtype;
  v_target uuid := (p_preference->>'target_id')::uuid;
  v_slot text := p_preference->>'slot';
  v_slot_memory_id uuid;
  v_observed timestamptz;
  v_heads uuid[];
  v_noop_evidence jsonb;
  v_pin public.memory_pins%rowtype;
  v_new_id uuid;
  v_operation uuid;
  v_replay public.memory_capture_events%rowtype;
begin
  if p_user_id is distinct from 'user' or p_category is distinct from 'relationship_preference'
    or p_idempotency_key is distinct from 'capture-event-v1:' || p_conversation_id || ':' || p_event_start_message_id::text
    or p_preference->>'intent' is distinct from 'durable'
    or (v_slot is not null and v_slot not in ('address_user', 'address_companion'))
    or not exists (
      select 1 from jsonb_array_elements(p_sources) s
      where s->>'source_message_id' = p_current_message_id::text
        and s->>'evidence_type' in ('assertion', 'confirmation', 'correction')
    )
  then raise exception 'PREFERENCE_EVIDENCE_INVALID'; end if;

  -- Writes across windows are serialized independently of reply completion.
  perform pg_advisory_xact_lock(hashtextextended('memory-preference:' || p_user_id, 0));
  perform pg_advisory_xact_lock(hashtextextended('memory-event:' || p_user_id || ':' || p_conversation_id, 0));
  select * into v_source from public.messages m where m.id = p_current_message_id
    and m.user_id = p_user_id and m.conversation_id = p_conversation_id and m.role = 'user';
  if not found then raise exception 'PREFERENCE_SOURCE_INVALID'; end if;

  -- The wrapped writer still owns event idempotency and exact provenance.
  select * into v_replay from public.memory_capture_events e where e.user_id = p_user_id
    and e.conversation_id = p_conversation_id and e.event_start_message_id = p_event_start_message_id;
  if v_replay.status in ('captured', 'closed') then return null; end if;

  select s.memory_id into v_slot_memory_id from public.memory_preference_slots s
    where s.user_id = p_user_id and s.slot = v_slot;

  -- UI edits already create a supersedes chain. Traverse it so a capture
  -- judged against an older edition cannot revive it or erase a manual edit.
  with recursive related(id) as (
    select i.id from public.memory_items i where i.user_id = p_user_id
      and i.category = 'relationship_preference' and (i.id = v_target or i.id = v_slot_memory_id)
    union
    select r.from_memory_id from public.memory_relations r join related a on a.id = r.to_memory_id
      where r.user_id = p_user_id and r.relation_type = 'supersedes'
  )
  select array_agg(i.id) into v_heads from public.memory_items i join related a on a.id = i.id
  where i.user_id = p_user_id
    and not exists (
      select 1 from public.memory_relations r where r.user_id = p_user_id
      and r.to_memory_id = i.id and r.relation_type = 'supersedes'
    );
  if cardinality(v_heads) > 1 then return null; end if;
  select * into v_old from public.memory_items where user_id = p_user_id and id = v_heads[1] for update;

  if v_old.id is null then
    if v_target is not null then return null; end if;
    if v_slot is null and p_preference->>'catalog_version' is distinct from
      public.xiaoc_memory_preference_catalog_version(p_user_id) then return null; end if;
  else
    if v_old.category <> 'relationship_preference' or v_old.lifecycle_status = 'superseded' then return null; end if;

    select max(p.observed_at) into v_observed from public.memory_provenance p
      where p.user_id = p_user_id and p.memory_id = v_old.id;
    v_observed := greatest(coalesce(v_observed, v_old.updated_at), case
      when v_old.lifecycle_status <> 'active' then v_old.updated_at end);
    if v_observed is not null and v_source.created_at <= v_observed then return null; end if;

    if v_old.lifecycle_status = 'active'
      and v_old.canonical_content = btrim(p_canonical_content) then
      -- An explicit reaffirmation protects the live preference from a delayed
      -- older reversal, without changing the Core edition or cache bytes.
      select s.value into v_noop_evidence from jsonb_array_elements(p_sources) s
        where s.value->>'source_message_id' = p_current_message_id::text
          and s.value->>'source_role' = 'user'
          and s.value->>'evidence_type' in ('assertion', 'confirmation', 'correction')
          and nullif(btrim(s.value->>'evidence_text'), '') is not null
          and position(s.value->>'evidence_text' in v_source.content) > 0 limit 1;
      if v_noop_evidence is null then raise exception 'PREFERENCE_EVIDENCE_INVALID'; end if;
      insert into public.memory_provenance (user_id,memory_id,source_kind,source_locator_key,
        source_message_id,source_conversation_id,source_role,evidence_text,evidence_hash,evidence_type,observed_at)
      values (p_user_id,v_old.id,'message','message:' || v_source.id,v_source.id,p_conversation_id,
        'user',v_noop_evidence->>'evidence_text',
        encode(extensions.digest(convert_to(v_noop_evidence->>'evidence_text','UTF8'),'sha256'),'hex'),
        v_noop_evidence->>'evidence_type',v_source.created_at)
      on conflict (user_id,memory_id,source_kind,source_locator_key,evidence_hash) do nothing;
      if v_slot is not null then
        insert into public.memory_preference_slots (user_id, slot, memory_id) values (p_user_id, v_slot, v_old.id)
          on conflict (user_id, slot) do update set memory_id = excluded.memory_id;
      end if;
      return null;
    end if;
  end if;

  v_new_id := public.xiaoc_memory_capture_event_verified(
    p_user_id, p_conversation_id, p_event_start_message_id, p_current_message_id,
    p_sources, p_canonical_content, p_category, p_temporal, p_idempotency_key);
  if v_new_id = v_old.id then return null; end if;
  if v_slot is not null then
    insert into public.memory_preference_slots (user_id, slot, memory_id) values (p_user_id, v_slot, v_new_id)
      on conflict (user_id, slot) do update set memory_id = excluded.memory_id;
  end if;
  if v_old.id is null then return v_new_id; end if;

  select o.id into strict v_operation from public.memory_operations o
    where o.user_id = p_user_id and o.operation_type = 'capture_verified'
      and o.idempotency_key = p_idempotency_key and o.result_status = 'success';
  insert into public.memory_relations (user_id, from_memory_id, to_memory_id, relation_type, operation_id)
    values (p_user_id, v_new_id, v_old.id, 'supersedes', v_operation);

  if v_old.lifecycle_status = 'active' then
    update public.memory_items set lifecycle_status = 'superseded', superseded_at = clock_timestamp(),
      revision = revision + 1, updated_at = clock_timestamp()
      where user_id = p_user_id and id = v_old.id;
    update public.memory_embeddings set rollout_status = 'stale'
      where user_id = p_user_id and memory_id = v_old.id and rollout_status in ('active', 'shadow');
    select * into v_pin from public.memory_pins p where p.user_id = p_user_id
      and p.memory_id = v_old.id and p.scope = 'core' and p.pin_status = 'active' for update;
    if found then
      update public.memory_pins set pin_status = 'inactive', operation_id = v_operation, unpinned_at = clock_timestamp()
        where user_id = p_user_id and id = v_pin.id;
      insert into public.memory_pins (user_id, memory_id, scope, ordinal, pin_status, pinned_by, operation_id, pinned_at)
        values (p_user_id, v_new_id, 'core', v_pin.ordinal, 'active', v_pin.pinned_by, v_operation, clock_timestamp());
    end if;
  end if;
  return v_new_id;
end;
$$;

revoke all on function public.xiaoc_memory_sync_owned_core_snapshot(text,text,boolean) from public,anon,authenticated;
revoke all on function public.xiaoc_memory_preference_catalog_version(text) from public,anon,authenticated;
revoke all on function public.xiaoc_memory_preference_catalog(text) from public,anon,authenticated;
revoke all on function public.xiaoc_memory_capture_current_preference(text,text,uuid,uuid,jsonb,text,text,jsonb,text,jsonb) from public,anon,authenticated;
grant execute on function public.xiaoc_memory_sync_owned_core_snapshot(text,text,boolean) to service_role;
grant execute on function public.xiaoc_memory_preference_catalog(text) to service_role;
grant execute on function public.xiaoc_memory_capture_current_preference(text,text,uuid,uuid,jsonb,text,text,jsonb,text,jsonb) to service_role;

commit;
