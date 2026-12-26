begin;
set local lock_timeout = '10s';

create or replace function public.xiaoc_commit_conversation_summary(
  p_user_id text, p_conversation_id text, p_expected_updated_at timestamptz,
  p_expected_checkpoint timestamptz, p_summary text, p_segments jsonb,
  p_checkpoint timestamptz, p_reset boolean default false
)
returns boolean language plpgsql security invoker
set search_path = public, pg_catalog
as $$
begin
  perform 1 from public.conversations
    where user_id = p_user_id and conversation_id = p_conversation_id for no key update;
  if not found then return false; end if;
  if jsonb_typeof(p_segments) is distinct from 'array'
    or (not p_reset and (p_checkpoint is null or p_checkpoint < p_expected_checkpoint))
  then raise exception 'SUMMARY_STATE_INVALID'; end if;

  if p_reset or (p_expected_updated_at is null and p_expected_checkpoint is null) then
    insert into public.conversation_summary (conversation_id, summary, summary_segments, last_summarized_at, updated_at)
    values (p_conversation_id, p_summary, p_segments, p_checkpoint, clock_timestamp())
    on conflict (conversation_id) do update set
      summary = excluded.summary, summary_segments = excluded.summary_segments,
      last_summarized_at = excluded.last_summarized_at,
      updated_at = greatest(clock_timestamp(), conversation_summary.updated_at + interval '1 microsecond')
    where p_reset or (conversation_summary.updated_at is null and conversation_summary.last_summarized_at is null);
  else
    update public.conversation_summary
    set summary = p_summary, summary_segments = p_segments, last_summarized_at = p_checkpoint,
      updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
    where conversation_id = p_conversation_id
      and updated_at is not distinct from p_expected_updated_at
      and last_summarized_at is not distinct from p_expected_checkpoint;
  end if;
  return found;
end;
$$;

create or replace function public.xiaoc_commit_shared_working_context(
  p_user_id text, p_conversation_id text, p_context_id uuid,
  p_expected_bound_at timestamptz, p_expected_updated_at timestamptz, p_working_context jsonb
)
returns boolean language plpgsql security invoker
set search_path = public, pg_catalog
as $$
begin
  -- Lock the binding so a late result cannot write into an unbound/rebound space.
  perform 1 from public.conversations
    where user_id = p_user_id and conversation_id = p_conversation_id
      and shared_context_id = p_context_id
      and shared_context_bound_at is not distinct from p_expected_bound_at
    for no key update;
  if not found then return false; end if;
  update public.shared_contexts
  set working_context = p_working_context,
    updated_at = greatest(clock_timestamp(), updated_at + interval '1 microsecond')
  where user_id = p_user_id and id = p_context_id and status = 'active'
    and updated_at = p_expected_updated_at;
  return found;
end;
$$;

create or replace function public.xiaoc_merge_message_metadata(
  p_user_id text, p_conversation_id text, p_message_id uuid, p_role text, p_patch jsonb
)
returns boolean language plpgsql security invoker
set search_path = public, pg_catalog
as $$
begin
  if jsonb_typeof(p_patch) is distinct from 'object' then raise exception 'MESSAGE_METADATA_PATCH_INVALID'; end if;
  update public.messages
    set metadata = coalesce(nullif(metadata, 'null'::jsonb), '{}'::jsonb) || p_patch
    where id = p_message_id and user_id = p_user_id and conversation_id = p_conversation_id and role = p_role
      and (metadata is null or jsonb_typeof(metadata) in ('object', 'null'));
  return found;
end;
$$;

-- Follow editions produced by manual edit, without guessing slot identities
-- from free text or resurrecting a deleted/superseded edition.
create or replace function public.xiaoc_current_address_preferences(p_user_id text)
returns jsonb language sql stable security definer
set search_path = public, pg_catalog
as $$
  with recursive lineage(slot, memory_id) as (
    select slot, memory_id from public.memory_preference_slots where user_id = p_user_id and p_user_id = 'user'
    union
    select l.slot, r.from_memory_id
    from lineage l join public.memory_relations r on r.to_memory_id = l.memory_id
      and r.user_id = p_user_id and r.relation_type = 'supersedes'
  ), heads as (
    select l.slot, m.id, m.canonical_content,
      m.category = 'relationship_preference' and m.lifecycle_status = 'active' and m.resolved_at is null
      and (m.valid_from is null or m.valid_from <= statement_timestamp())
      and (m.valid_until is null or m.valid_until >= statement_timestamp())
      and m.origin_system = 'xiaoc_native' and m.retrieval_tier is null
      and m.provenance_status in ('verified_user','derived_verified','manual_confirmed')
      and m.authority_tier = 'native_verified'
      and not exists (
        select 1 from public.memory_relations r where r.user_id = p_user_id
          and r.to_memory_id = m.id and r.relation_type = 'revalidates'
      ) as eligible
    from lineage l join public.memory_items m on m.id = l.memory_id and m.user_id = p_user_id
    where not exists (
      select 1 from public.memory_relations r where r.user_id = p_user_id
        and r.to_memory_id = m.id and r.relation_type = 'supersedes'
    )
  ), slots as (
    select l.slot,
      case
        when count(h.id) <> 1 then jsonb_build_object('state','unavailable')
        when not coalesce(bool_and(h.eligible), false) then jsonb_build_object('state','inactive')
        when max(length(h.canonical_content)) > 320 then jsonb_build_object('state','unavailable')
        else jsonb_build_object('state','active','id', min(h.id::text),'content',min(h.canonical_content))
      end as preference
    from (select distinct slot from lineage) l left join heads h on h.slot = l.slot
    group by l.slot
  )
  select coalesce(jsonb_object_agg(slot, preference), '{}'::jsonb) from slots;
$$;

create or replace function public.xiaoc_read_chat_memory_state(p_user_id text, p_conversation_id text)
returns jsonb language plpgsql security invoker
set search_path = public, pg_catalog
as $$
declare v_core jsonb;
begin
  select to_jsonb(c) into v_core
  from public.xiaoc_memory_sync_owned_core_snapshot(p_user_id, p_conversation_id, true) c;
  return jsonb_build_object('core', v_core, 'address', public.xiaoc_current_address_preferences(p_user_id));
end;
$$;

revoke all on function public.xiaoc_commit_conversation_summary(text,text,timestamptz,timestamptz,text,jsonb,timestamptz,boolean),
  public.xiaoc_commit_shared_working_context(text,text,uuid,timestamptz,timestamptz,jsonb),
  public.xiaoc_merge_message_metadata(text,text,uuid,text,jsonb),
  public.xiaoc_current_address_preferences(text),
  public.xiaoc_read_chat_memory_state(text,text)
  from public, anon, authenticated;
grant execute on function public.xiaoc_commit_conversation_summary(text,text,timestamptz,timestamptz,text,jsonb,timestamptz,boolean),
  public.xiaoc_commit_shared_working_context(text,text,uuid,timestamptz,timestamptz,jsonb),
  public.xiaoc_merge_message_metadata(text,text,uuid,text,jsonb),
  public.xiaoc_current_address_preferences(text),
  public.xiaoc_read_chat_memory_state(text,text)
  to service_role;

commit;
