begin;
set local lock_timeout = '10s';

create table if not exists public.private_chat_turns (
  user_id text not null,
  conversation_id text not null,
  client_message_id text not null check (length(client_message_id) between 1 and 160),
  user_message_id uuid not null unique references public.messages(id) on delete cascade,
  assistant_message_id uuid references public.messages(id) on delete set null,
  state text not null check (state in ('processing', 'completed', 'retryable_failed', 'outcome_unknown')),
  lease_id uuid not null,
  lease_until timestamptz not null,
  external_started boolean not null default false,
  model text not null,
  file_text text check (length(file_text) <= 12000),
  created_at timestamptz not null default clock_timestamp(),
  primary key (user_id, conversation_id, client_message_id)
);

create index if not exists private_chat_turn_excerpts_idx
  on public.private_chat_turns(created_at) where file_text is not null;

alter table public.private_chat_turns enable row level security;
revoke all on table public.private_chat_turns from public, anon, authenticated, service_role;

-- Service-only transaction. The client never gets the lease or the stored file excerpt.
create or replace function public.xiaoc_private_chat_turn(
  p_user_id text, p_conversation_id text, p_client_message_id text,
  p_action text, p_lease_id uuid default null, p_content text default null,
  p_metadata jsonb default null, p_model text default null, p_file_text text default null
)
returns jsonb language plpgsql security definer
set search_path = public, pg_catalog
as $$
declare
  v_turn public.private_chat_turns%rowtype;
  v_user public.messages%rowtype;
  v_assistant public.messages%rowtype;
  v_found boolean;
  v_new boolean := false;
  v_acquired boolean := false;
  v_state text;
  v_now timestamptz;
begin
  if p_user_id is distinct from 'user' or coalesce(length(p_conversation_id), 0) not between 1 and 160
    or coalesce(length(p_client_message_id), 0) not between 1 and 160
    or p_action is null or p_action not in ('status','claim','resume','begin_external','reject_first','fail','complete') then
    raise exception 'PRIVATE_CHAT_TURN_INVALID';
  end if;

  -- Covers the first insert too. Row locks alone cannot serialize a missing turn.
  perform pg_advisory_xact_lock(hashtextextended('private-chat-turn:' || p_user_id || chr(31)
    || p_conversation_id || chr(31) || p_client_message_id, 0));
  v_now := clock_timestamp();
  select * into v_turn from public.private_chat_turns
    where user_id = p_user_id and conversation_id = p_conversation_id
      and client_message_id = p_client_message_id for update;
  v_found := found;

  if not v_found then
    if p_action not in ('status', 'claim', 'resume') then
      return jsonb_build_object('state', 'outcome_unknown');
    end if;
    -- Old clients/versions may have written messages without a delivery row.
    select * into v_user from public.messages
      where user_id = p_user_id and conversation_id = p_conversation_id and role = 'user'
        and metadata->>'clientMessageId' = p_client_message_id
      order by created_at, id limit 1;
    if found then
      select * into v_assistant from public.messages
        where user_id = p_user_id and conversation_id = p_conversation_id and role = 'assistant'
          and metadata->>'replyToUserMessageId' = v_user.id::text
        order by created_at, id limit 1;
      return jsonb_build_object('state', case when v_assistant.id is null then 'outcome_unknown' else 'completed' end,
        'user_message_id', v_user.id, 'assistant_message_id', v_assistant.id);
    end if;
    if p_action <> 'claim' then return jsonb_build_object('state', 'missing'); end if;
    if p_content is null or p_model is null then raise exception 'PRIVATE_CHAT_TURN_INPUT_REQUIRED'; end if;
    insert into public.conversations(conversation_id, user_id, title)
      values (p_conversation_id, p_user_id, coalesce(nullif(left(trim(regexp_replace(p_content, '\s+', ' ', 'g')), 20), ''), '新对话'))
      on conflict (conversation_id) do nothing;
    perform 1 from public.conversations where conversation_id = p_conversation_id and user_id = p_user_id for key share;
    if not found then raise exception 'PRIVATE_CHAT_TURN_CONVERSATION_INVALID'; end if;

    insert into public.messages(user_id, conversation_id, role, content, metadata, created_at)
      values (p_user_id, p_conversation_id, 'user', p_content,
        coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object('clientMessageId', p_client_message_id, 'privateChatTurn', true, 'privateChatTurnState', 'processing'), v_now)
      returning * into v_user;
    insert into public.private_chat_turns(user_id, conversation_id, client_message_id, user_message_id,
      state, lease_id, lease_until, model, file_text)
      values (p_user_id, p_conversation_id, p_client_message_id, v_user.id,
        'processing', gen_random_uuid(), v_now + interval '3 minutes', p_model, nullif(p_file_text, ''))
      returning * into v_turn;
    v_acquired := true;
    v_new := true;
  else
    v_state := v_turn.state;
    if v_state = 'processing' and v_turn.lease_until <= v_now then
      v_state := case when v_turn.external_started then 'outcome_unknown' else 'retryable_failed' end;
    end if;

    if v_state = 'retryable_failed' and v_turn.file_text is null and exists (
      select 1 from public.messages where id = v_turn.user_message_id
        and metadata @> '{"replayRequiresFileText":true}'::jsonb
    ) then
      return jsonb_build_object('state', 'input_expired', 'user_message_id', v_turn.user_message_id);
    end if;

    if p_action in ('claim', 'resume') and v_state = 'retryable_failed' then
      update public.private_chat_turns set state = 'processing', lease_id = gen_random_uuid(),
        lease_until = v_now + interval '3 minutes', external_started = false
        where user_message_id = v_turn.user_message_id returning * into v_turn;
      update public.messages set metadata = metadata || '{"privateChatTurnState":"processing"}'::jsonb
        where id = v_turn.user_message_id returning * into strict v_user;
      v_acquired := true;
    elsif p_action not in ('claim', 'resume', 'status') then
      if p_lease_id is distinct from v_turn.lease_id or v_turn.state <> 'processing' then
        return jsonb_build_object('state', v_state, 'user_message_id', v_turn.user_message_id,
          'assistant_message_id', v_turn.assistant_message_id);
      end if;

      if p_action = 'begin_external' and v_state = 'processing' then
        update public.private_chat_turns set external_started = true, lease_until = v_now + interval '3 minutes'
          where user_message_id = v_turn.user_message_id;
        return jsonb_build_object('state', 'processing', 'authorized', true);
      elsif p_action = 'fail' or p_action = 'reject_first' then
        update public.private_chat_turns set
          state = case when external_started and p_action <> 'reject_first'
            then 'outcome_unknown' else 'retryable_failed' end,
          file_text = case when external_started and p_action <> 'reject_first' then null else file_text end
          where user_message_id = v_turn.user_message_id returning * into v_turn;
        update public.messages set metadata = metadata || jsonb_build_object('privateChatTurnState', v_turn.state)
          where id = v_turn.user_message_id;
      elsif p_action = 'complete' and v_turn.external_started then
        -- A late result can still commit with its original lease. An ambiguous
        -- paid attempt is never reclaimed, so there cannot be a second owner.
        insert into public.messages(user_id, conversation_id, role, content, metadata)
          values (p_user_id, p_conversation_id, 'assistant', p_content,
            coalesce(p_metadata, '{}'::jsonb) || jsonb_build_object(
              'replyToUserMessageId', v_turn.user_message_id, 'replyToClientMessageId', p_client_message_id))
          returning * into v_assistant;
        update public.private_chat_turns set state = 'completed', assistant_message_id = v_assistant.id, file_text = null
          where user_message_id = v_turn.user_message_id returning * into v_turn;
        update public.messages set metadata = metadata || '{"privateChatTurnState":"completed"}'::jsonb
          where id = v_turn.user_message_id;
      end if;
    end if;
  end if;

  v_state := v_turn.state;
  if v_state = 'processing' and v_turn.lease_until <= v_now then
    v_state := case when v_turn.external_started then 'outcome_unknown' else 'retryable_failed' end;
  end if;
  return jsonb_build_object('state', v_state, 'user_message_id', v_turn.user_message_id,
    'assistant_message_id', v_turn.assistant_message_id, 'model', v_turn.model, 'created', v_new)
    || case when v_acquired then jsonb_build_object('lease_id', v_turn.lease_id,
      'content', v_user.content, 'metadata', v_user.metadata, 'created_at', v_user.created_at,
      'file_text', v_turn.file_text) else '{}'::jsonb end;
end;
$$;

-- Excerpts exist only to recover a previously accepted turn. A failed/unknown
-- turn can still be inspected after this retention window.
create or replace function public.xiaoc_trim_chat_turn_excerpts()
returns void language sql security definer
set search_path = public, pg_catalog
as $$
  update public.private_chat_turns set file_text = null
    where file_text is not null and created_at < clock_timestamp() - interval '1 day';
$$;

revoke all on function public.xiaoc_private_chat_turn(text,text,text,text,uuid,text,jsonb,text,text),
  public.xiaoc_trim_chat_turn_excerpts() from public, anon, authenticated;
grant execute on function public.xiaoc_private_chat_turn(text,text,text,text,uuid,text,jsonb,text,text),
  public.xiaoc_trim_chat_turn_excerpts() to service_role;

commit;
