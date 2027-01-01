begin;
set local lock_timeout = '10s';

-- Keep the existing RPC and response keys. Return only the old statements
-- whose user evidence is from this conversation and whose successor is a
-- verified current address preference. No stored Summary is edited.
create or replace function public.xiaoc_read_chat_memory_state(p_user_id text, p_conversation_id text)
returns jsonb language plpgsql security invoker
set search_path = public, pg_catalog
as $$
declare
  v_core jsonb;
  v_address jsonb;
  v_superseded jsonb;
begin
  select to_jsonb(c) into v_core
  from public.xiaoc_memory_sync_owned_core_snapshot(p_user_id, p_conversation_id, true) c;
  v_address := public.xiaoc_current_address_preferences(p_user_id);

  select jsonb_agg(to_jsonb(f)) into v_superseded
  from (
    select distinct p.source_message_id, old.canonical_content as content, replacement.replaced_before
    from jsonb_each(v_address) slot
    join public.memory_items live on live.user_id = p_user_id
      and live.id = (slot.value->>'id')::uuid and live.lifecycle_status = 'active'
      and live.canonical_content = slot.value->>'content'
    join public.memory_relations r on r.user_id = live.user_id
      and r.from_memory_id = live.id and r.relation_type = 'supersedes'
    join public.memory_items old on old.user_id = r.user_id and old.id = r.to_memory_id
      and old.lifecycle_status = 'superseded' and old.category = live.category
      and old.origin_system = 'xiaoc_native' and old.authority_tier = 'native_verified'
      and old.provenance_status in ('verified_user', 'derived_verified', 'manual_confirmed')
      and old.event_time is null and old.valid_until is null and old.resolved_at is null
      and length(old.canonical_content) <= 320
    join public.memory_provenance p on p.user_id = old.user_id and p.memory_id = old.id
      and p.source_kind = 'message' and p.source_role = 'user'
      and p.source_conversation_id = p_conversation_id
      and p.evidence_type in ('assertion', 'confirmation', 'correction')
    join public.messages m on m.id = p.source_message_id and m.user_id = p.user_id
      and m.conversation_id = p_conversation_id and m.role = 'user'
    cross join lateral (
      select min(n.observed_at) as replaced_before
      from public.memory_provenance n where n.user_id = live.user_id and n.memory_id = live.id
        and n.source_role = 'user' and n.evidence_type in ('assertion', 'confirmation', 'correction')
    ) replacement
    where v_core is not null and slot.value->>'state' = 'active'
      and m.created_at < replacement.replaced_before
      and not exists (
        select 1 from jsonb_each(v_address) current_slot
        where current_slot.value->>'content' = old.canonical_content
      )
    order by replacement.replaced_before desc, p.source_message_id, old.canonical_content
    limit 12
  ) f;

  return jsonb_build_object('core', v_core, 'address', v_address,
    'superseded_summary_facts', coalesce(v_superseded, '[]'::jsonb));
end;
$$;

revoke all on function public.xiaoc_read_chat_memory_state(text,text) from public, anon, authenticated;
grant execute on function public.xiaoc_read_chat_memory_state(text,text) to service_role;

commit;
