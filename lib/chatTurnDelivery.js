import { normalizeUserVoiceAsset } from "./userVoice.js"

export function buildChatUserMetadata({ imageUrls, imageKinds, fileName, fileMimeType, fileSize, userVoice, fileText }) {
  const voice = normalizeUserVoiceAsset(userVoice)
  return {
    ...(imageUrls.length ? { imageUrl: imageUrls[0], imageUrls, imageKinds } : {}),
    ...(fileName ? { fileName, fileMimeType: fileMimeType || null, fileSize: fileSize || null,
      ...(fileText ? { replayRequiresFileText: true } : {}) } : {}),
    ...(voice ? { userVoice: voice } : {}),
  }
}

export async function transitionChatTurn(client, key, action, fields = {}) {
  const { data, error } = await client.rpc("xiaoc_private_chat_turn", {
    p_user_id: key.userId,
    p_conversation_id: key.conversationId,
    p_client_message_id: key.clientMessageId,
    p_action: action,
    ...fields,
  })
  if (error || !data?.state || (data.lease_id && (typeof data.lease_id !== "string"
    || typeof data.user_message_id !== "string" || !data.user_message_id))) {
    throw Object.assign(new Error("Chat turn storage unavailable"), {
      code: "chat_turn_storage_unavailable",
      status: 503,
      dbCode: error?.code,
    })
  }
  return data
}

export function chatTurnStatusBody(turn, conversationId) {
  return {
    turn_state: turn.state,
    conversation_id: conversationId,
    user_message_id: turn.user_message_id || null,
    assistant_message_id: turn.assistant_message_id || null,
    processing: turn.state === "processing",
    retryable: turn.state === "retryable_failed" || turn.state === "missing",
  }
}

export function respondChatTurnState(res, turn, conversationId) {
  const body = chatTurnStatusBody(turn, conversationId)
  if (body.processing) return res.status(202).json(body)
  const code = body.retryable ? "chat_turn_retryable"
    : turn.state === "input_expired" ? "chat_turn_input_expired" : "chat_turn_outcome_unknown"
  return res.status(body.retryable ? 503 : 409).json({ ...body, code, error: code })
}

export function isConfirmedProviderRejection(status) {
  return [400, 401, 402, 403, 404, 422, 429].includes(status)
}
