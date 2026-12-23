// The shared restore pointer tracks user activity. A late assistant reply or
// worker retry must not turn its delivery destination into a user selection.
export async function recordLastConversation(client, {
  userId,
  conversationId,
  userMessageCreatedAt,
}) {
  const payload = {
    user_id: userId,
    last_conversation_id: conversationId,
    last_conversation: conversationId,
    updated_at: userMessageCreatedAt,
  }

  async function updateExisting() {
    const { data, error } = await client.from("user_state")
      .update(payload)
      .eq("user_id", userId)
      .or(`updated_at.is.null,updated_at.lt.${userMessageCreatedAt}`)
      .select("user_id")
      .maybeSingle()
    if (error) throw error
    return data
  }
  if (await updateExisting()) return

  // Initialize a missing row without replacing a newer selection if it won
  // either the first insert or the conditional update.
  const { data: inserted, error: insertError } = await client.from("user_state").upsert(payload, {
    onConflict: "user_id",
    ignoreDuplicates: true,
  }).select("user_id").maybeSingle()
  if (insertError) throw insertError
  // A concurrent first write may have inserted an older selection.
  if (!inserted) await updateExisting()
}
