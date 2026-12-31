begin;

create index if not exists messages_private_proactive_owner_recent_idx
  on public.messages (user_id, created_at desc, id desc)
  where role = 'assistant' and metadata @> '{"proactive":true}'::jsonb;

create index if not exists messages_private_user_owner_recent_idx
  on public.messages (user_id, created_at desc, id desc) where role = 'user';

-- Observe the two delivery watermarks and the bounded expression history in the
-- same snapshot. Only assistant rows already delivered as proactive are read.
create or replace function public.xiaoc_read_proactive_contacts(p_user_id text)
returns jsonb language sql stable security definer
set search_path = pg_catalog, public
as $$
  with latest_user as (
    select id, created_at from public.messages where user_id = p_user_id and role = 'user'
    order by created_at desc, id desc limit 1
  ), contacts as (
    select id, conversation_id, created_at, content, metadata
    from public.messages where user_id = p_user_id and role = 'assistant'
      and metadata @> '{"proactive":true}'::jsonb
    order by created_at desc, id desc limit 6
  )
  select jsonb_build_object(
    'latest_user_id', (select id from latest_user),
    'latest_contact_id', (select id from contacts order by created_at desc, id desc limit 1),
    'contacts', coalesce((
      select jsonb_agg(jsonb_build_object(
        'created_at', c.created_at, 'role', 'assistant',
        'source', coalesce(c.metadata->>'proactiveType', c.metadata->>'proactive_type'),
        'crossWindowHistoryDerived', c.metadata->'crossWindowHistoryDerived',
        'content', case when c.metadata->'crossWindowHistoryDerived' is distinct from 'true'::jsonb then left(c.content, 90) end,
        'intent', case when c.metadata->'crossWindowHistoryDerived' is distinct from 'true'::jsonb then left(coalesce(
          c.metadata#>>'{inactivityGeneration,contact_motivation}',
          c.metadata#>>'{weatherLiveSend,generation,contact_motivation}'), 40) end,
        'response', case
          when u.created_at is null or u.created_at <= c.created_at then 'no_later_user_message'
          when exists (select 1 from public.messages r where r.user_id = p_user_id and r.role = 'user'
            and r.conversation_id = c.conversation_id and r.created_at > c.created_at) then 'same_window'
          else 'other_window' end
      ) order by c.created_at desc, c.id desc)
      from contacts c left join latest_user u on true where c.created_at >= now() - interval '3 days'
    ), '[]'::jsonb));
$$;

-- Serialize the final write only. Each source still owns its own eligibility,
-- model call, retry budget and receipt. A generation outrun by another contact
-- or a new user message is discarded rather than silently regenerated.
create or replace function public.xiaoc_commit_proactive_contact(
  p_user_id text, p_source text, p_work_id bigint, p_claimed_at timestamptz,
  p_before_user uuid, p_before_contact uuid, p_conversation_id text, p_content text,
  p_metadata jsonb default '{}'::jsonb, p_delivery_task_id bigint default null
) returns jsonb language plpgsql security definer
set search_path = pg_catalog, public
as $$
declare
  v_task public.xiaoc_proactive_tasks%rowtype;
  v_delivery_id bigint := coalesce(p_delivery_task_id, p_work_id);
  v_before jsonb;
  v_result jsonb;
  v_message_id uuid;
  v_window text;
  v_title text;
begin
  if nullif(p_user_id, '') is null or p_claimed_at is null or p_work_id is null
    or nullif(btrim(p_content), '') is null or nullif(p_conversation_id, '') is null
    or p_source is null or p_source not in ('inactivity_reach_out', 'proactive_attention_wakeup',
      'weather_shadow_check', 'moment_private_follow_up', 'plan_follow_up') then
    raise exception using errcode = '22023', message = 'proactive_contact_invalid';
  end if;

  perform pg_advisory_xact_lock(hashtextextended('xiaoc_proactive_contact:' || p_user_id, 0));

  if p_source = 'moment_private_follow_up' then
    v_result := public.xiaoc_commit_moment_activity(p_work_id, p_user_id, p_claimed_at, 'private_follow_up');
    if v_result->>'status' <> 'ready' then return v_result; end if;
  else
    select * into v_task from public.xiaoc_proactive_tasks
      where id = p_work_id and user_id = p_user_id and type = p_source for update;
    if not found or v_task.status <> 'processing' or v_task.updated_at is distinct from p_claimed_at then
      return jsonb_build_object('status','stale');
    end if;
    if v_delivery_id <> p_work_id and (p_source <> 'inactivity_reach_out' or not exists (
      select 1 from public.xiaoc_proactive_tasks b where b.user_id = p_user_id
        and b.type = 'inactivity_contact_budget' and b.source_type = 'silence_anchor'
        and b.source_id = coalesce(nullif(v_task.payload->>'silence_anchor_message_id',''),
          nullif(v_task.payload->>'assistant_message_id',''), nullif(v_task.payload->>'user_message_id',''), v_task.source_id)
        and b.payload->>'delivery_task_id' = v_delivery_id::text
    )) then
      raise exception using errcode = '22023', message = 'proactive_contact_delivery_task_mismatch';
    end if;
    select id, conversation_id into v_message_id, v_window from public.messages
      where user_id = p_user_id and role = 'assistant' and metadata @> '{"proactive":true}'::jsonb
        and metadata->>'proactiveTaskId' = v_delivery_id::text
      order by created_at, id limit 1;
    if v_message_id is not null then
      update public.xiaoc_proactive_tasks set message_id = v_message_id::text, conversation_id = v_window where id = p_work_id;
      return jsonb_build_object('status','already_applied','id',v_message_id,'conversation_id',v_window);
    end if;
    if v_task.message_id is not null then
      -- A durable receipt still represents delivery after the chat is deleted.
      return jsonb_build_object('status','already_applied','id',v_task.message_id,'conversation_id',v_task.conversation_id);
    end if;
  end if;

  -- Body-free snapshot right before the write, after taking both locks.
  select jsonb_build_object(
    'user_id', (select id from public.messages where user_id = p_user_id and role = 'user'
      order by created_at desc, id desc limit 1),
    'contact_id', (select id from public.messages where user_id = p_user_id and role = 'assistant'
      and metadata @> '{"proactive":true}'::jsonb order by created_at desc, id desc limit 1)
  ) into v_before;
  if (v_before->>'user_id')::uuid is distinct from p_before_user then
    return jsonb_build_object('status','user_advanced');
  end if;
  if (v_before->>'contact_id')::uuid is distinct from p_before_contact then
    return jsonb_build_object('status','contact_advanced');
  end if;

  if p_source = 'moment_private_follow_up' then
    return public.xiaoc_commit_moment_activity(p_work_id, p_user_id, p_claimed_at, 'private_follow_up', p_content, p_conversation_id);
  end if;

  v_title := case when length(btrim(p_content)) > 20 then rtrim(left(btrim(p_content), 20)) || E'\n...[已截断]' else btrim(p_content) end;
  insert into public.conversations (conversation_id, user_id, title)
    values (p_conversation_id, p_user_id, v_title) on conflict (conversation_id) do nothing;
  perform 1 from public.conversations where conversation_id = p_conversation_id and user_id = p_user_id for key share;
  if not found then
    raise exception using errcode = '22023', message = 'proactive_contact_conversation_mismatch';
  end if;
  insert into public.messages (conversation_id, user_id, role, content, metadata, created_at)
    values (p_conversation_id, p_user_id, 'assistant', p_content, coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
      'proactive', true, 'proactiveType', p_source, 'proactiveTaskId', v_delivery_id,
      'sourceType', v_task.source_type, 'sourceId', v_task.source_id), clock_timestamp()) returning id into v_message_id;
  update public.xiaoc_proactive_tasks set message_id = v_message_id::text, conversation_id = p_conversation_id where id = p_work_id;
  return jsonb_build_object('status','applied','id',v_message_id,'conversation_id',p_conversation_id);
end;
$$;

revoke all on function public.xiaoc_read_proactive_contacts(text),
  public.xiaoc_commit_proactive_contact(text,text,bigint,timestamptz,uuid,uuid,text,text,jsonb,bigint)
  from public, anon, authenticated;
grant execute on function public.xiaoc_read_proactive_contacts(text),
  public.xiaoc_commit_proactive_contact(text,text,bigint,timestamptz,uuid,uuid,text,text,jsonb,bigint)
  to service_role;

commit;
