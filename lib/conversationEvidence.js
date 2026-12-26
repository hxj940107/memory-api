export function isLocalConversationEvidence(message) {
  return message?.role !== "assistant" || message.metadata?.crossWindowHistoryDerived !== true
}
