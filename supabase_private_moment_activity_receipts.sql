begin;

-- The activity row is both the lease fence and the durable receipt. Only the
-- worker can call this RPC. No existing rows are changed by the migration.
create or replace function public.xiaoc_commit_moment_activity(
  p_activity_id bigint, p_user_id text, p_claimed_at timestamptz, p_action text,
  p_content text default null, p_conversation_id text default null
) returns jsonb language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  v_activity public.moment_xiaoc_activity%rowtype;
  v_moment_id public.moment_entries.id%type;
  v_comment_id public.moment_comments.id%type;
  v_message_id text;
  v_legacy_task_id public.xiaoc_proactive_tasks.id%type;
  v_title text;
begin
  select * into v_activity from public.moment_xiaoc_activity
    where id = p_activity_id and user_id = p_user_id for update;
  if not found or v_activity.status <> 'processing'
    or p_claimed_at is null or v_activity.updated_at is distinct from p_claimed_at then
    return jsonb_build_object('status', 'stale');
  end if;

  if (p_action = 'like' and v_activity.decision in ('like', 'like_and_comment')) is true then
    if v_activity.liked_at is not null then
      return jsonb_build_object('status', 'already_applied');
    end if;
  elsif (p_action = 'comment' and v_activity.decision in ('comment', 'like_and_comment')) is true then
    if v_activity.comment_id is not null then
      return jsonb_build_object('status', 'already_applied', 'id', v_activity.comment_id);
    end if;
  elsif (p_action = 'private_follow_up' and v_activity.decision = 'private_follow_up') is true then
    if v_activity.private_follow_up_message_id is not null then
      return jsonb_build_object('status', 'already_applied', 'id', v_activity.private_follow_up_message_id);
    end if;
  else
    raise exception using errcode = '22023', message = 'moment_activity_action_mismatch';
  end if;

  v_moment_id := v_activity.moment_id;
  if p_action = 'like' then
    update public.moment_entries set likes = greatest(coalesce(likes, 0), 0) + 1
      where id = v_moment_id and user_id = p_user_id;
    if not found then
      raise exception using errcode = 'P0002', message = 'moment_activity_target_missing';
    end if;
    update public.moment_xiaoc_activity set liked_at = clock_timestamp() where id = v_activity.id;
    return jsonb_build_object('status', 'applied');
  end if;

  perform 1 from public.moment_entries where id = v_moment_id and user_id = p_user_id for key share;
  if not found then
    raise exception using errcode = 'P0002', message = 'moment_activity_target_missing';
  end if;
  if p_action = 'comment' then
    if nullif(btrim(p_content), '') is null then
      raise exception using errcode = '22023', message = 'moment_activity_content_missing';
    end if;
    insert into public.moment_comments (user_id, moment_id, author_type, author_name, content, parent_id)
      values (p_user_id, v_moment_id, 'xiaoc', '小C', p_content, null)
      returning id into v_comment_id;
    update public.moment_xiaoc_activity set comment_id = v_comment_id::text where id = v_activity.id;
    return jsonb_build_object('status', 'applied', 'id', v_comment_id);
  end if;

  -- Recognize both immediate deliveries from the old worker and any already
  -- delivered task from the retired delayed path, without reactivating it.
  select id::text into v_message_id from public.messages
    where user_id = p_user_id and role = 'assistant'
      and metadata->>'proactiveActivityId' = v_activity.id::text
    order by created_at, id limit 1;
  if v_message_id is null then
    select id, message_id into v_legacy_task_id, v_message_id from public.xiaoc_proactive_tasks
      where user_id = p_user_id and type = 'moment_private_follow_up'
        and source_type = 'moment' and source_id = v_activity.moment_id;
    if v_message_id is null and v_legacy_task_id is not null then
      select id::text into v_message_id from public.messages
        where user_id = p_user_id and role = 'assistant'
          and metadata->>'proactiveTaskId' = v_legacy_task_id::text
          and metadata->>'proactiveType' = 'moment_private_follow_up'
        order by created_at, id limit 1;
    end if;
  end if;
  if v_message_id is not null then
    update public.moment_xiaoc_activity set private_follow_up_message_id = v_message_id where id = v_activity.id;
    return jsonb_build_object('status', 'already_applied', 'id', v_message_id);
  end if;
  if p_content is null then
    return jsonb_build_object('status', 'ready');
  end if;
  if nullif(btrim(p_content), '') is null or nullif(btrim(p_conversation_id), '') is null then
    raise exception using errcode = '22023', message = 'moment_activity_delivery_fields_missing';
  end if;

  v_title := case when length(btrim(p_content)) > 20
    then rtrim(left(btrim(p_content), 20)) || E'\n...[已截断]' else btrim(p_content) end;
  insert into public.conversations (conversation_id, user_id, title)
    values (p_conversation_id, p_user_id, v_title) on conflict (conversation_id) do nothing;
  perform 1 from public.conversations where conversation_id = p_conversation_id and user_id = p_user_id for key share;
  if not found then
    raise exception using errcode = '22023', message = 'moment_activity_conversation_mismatch';
  end if;
  insert into public.messages (conversation_id, user_id, role, content, metadata)
    values (p_conversation_id, p_user_id, 'assistant', p_content, jsonb_build_object(
      'proactive', true, 'proactiveType', 'moment_private_follow_up', 'sourceType', 'moment',
      'sourceId', v_activity.moment_id, 'proactiveActivityId', v_activity.id::text))
    returning id::text into v_message_id;
  update public.moment_xiaoc_activity set private_follow_up_message_id = v_message_id where id = v_activity.id;
  return jsonb_build_object('status', 'applied', 'id', v_message_id);
end;
$$;

revoke all on function public.xiaoc_commit_moment_activity(bigint,text,timestamptz,text,text,text)
  from public, anon, authenticated;
grant execute on function public.xiaoc_commit_moment_activity(bigint,text,timestamptz,text,text,text)
  to service_role;

commit;
