const MAX_HISTORICAL_SOURCES = 4

export function classifyConversationEvidence(message) {
  if (message?.role === "user") return "user_statement"
  if (message?.role !== "assistant") return "other"
  if (message.metadata?.crossWindowHistoryDerived === true || message.crossWindowHistoryDerived === true) {
    return "historical_reference"
  }
  return "assistant_expression"
}

export function isLocalConversationEvidence(message) {
  return classifyConversationEvidence(message) !== "historical_reference"
}

function historyAnchor(message) {
  return String(message.metadata?.crossWindowHistoryAnchor || message.metadata?.replyToUserMessageId || message.id || "")
}

// Keep the original lookup turn in the existing prompt window as long as its
// derivatives are visible to the model. This bounds inheritance without ever
// treating a surviving paraphrase as new evidence. The stored transcript stays intact.
export function scopeHistoricalPromptHistory(history) {
  const ids = new Set(history.map(message => String(message.id)))
  return history.filter(message => isLocalConversationEvidence(message) || ids.has(historyAnchor(message)))
}

export function buildHistoricalReplyMetadata(history, { anchorId, sources = [] } = {}) {
  const inherited = history.filter(message => !isLocalConversationEvidence(message))
  if (!inherited.length && !sources.length) return {}

  const anchors = new Set(inherited.map(historyAnchor))
  const oldest = history.find(message => anchors.has(String(message.id)))
  const refs = new Map()
  for (const source of [...sources, ...inherited.flatMap(message => message.metadata?.crossWindowHistorySources || [])]) {
    if (!source?.message_id || !source.conversation_id || !["user", "assistant"].includes(source.role)) continue
    refs.set(String(source.message_id), {
      message_id: String(source.message_id), conversation_id: String(source.conversation_id),
      role: source.role, spoken_at: source.spoken_at,
    })
  }
  return {
    crossWindowHistoryDerived: true,
    crossWindowHistoryAnchor: String(oldest?.id || anchorId),
    crossWindowHistorySources: [...refs.values()].slice(0, MAX_HISTORICAL_SOURCES),
  }
}
