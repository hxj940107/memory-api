export async function commitConversationSummary(client, {
  userId, conversationId, previous, summary = null, segments = [], checkpoint = null, reset = false,
}) {
  const { data, error } = await client.rpc("xiaoc_commit_conversation_summary", {
    p_user_id: userId,
    p_conversation_id: conversationId,
    p_expected_updated_at: previous?.updated_at ?? null,
    p_expected_checkpoint: previous?.last_summarized_at ?? null,
    p_summary: summary,
    p_segments: segments,
    p_checkpoint: checkpoint,
    p_reset: reset,
  })
  if (error) throw error
  return data === true
}

export async function commitSharedWorkingContext(client, {
  userId, conversationId, sharedContext, workingContext,
}) {
  const { data, error } = await client.rpc("xiaoc_commit_shared_working_context", {
    p_user_id: userId,
    p_conversation_id: conversationId,
    p_context_id: sharedContext.id,
    p_expected_bound_at: sharedContext.bound_at ?? null,
    p_expected_updated_at: sharedContext.updated_at,
    p_working_context: workingContext,
  })
  if (error) throw error
  return data === true
}

export async function mergeMessageMetadata(client, { userId, conversationId, messageId, role, patch }) {
  const { data, error } = await client.rpc("xiaoc_merge_message_metadata", {
    p_user_id: userId,
    p_conversation_id: conversationId,
    p_message_id: messageId,
    p_role: role,
    p_patch: patch,
  })
  if (error) throw error
  return data === true
}
