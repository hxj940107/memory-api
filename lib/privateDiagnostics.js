// Only code-shaped fields from known protocol namespaces cross the diagnostic boundary.
export function privateErrorFields(error) {
  const status = Number(error?.status)
  const code = error?.dbCode || error?.code
  const databaseOrTransportCode = typeof code === "string" &&
    /^(?:[0-9][0-9A-Z]{4}|PGRST[0-9]{3}|ECONNRESET|ECONNREFUSED|ETIMEDOUT|ENOTFOUND|EAI_AGAIN|UND_ERR_(?:CONNECT_TIMEOUT|HEADERS_TIMEOUT|BODY_TIMEOUT|SOCKET|ABORTED))$/.test(code)
      ? code : null
  return {
    ...(Number.isInteger(status) && status >= 400 && status <= 599 ? { status } : {}),
    ...(databaseOrTransportCode ? { diagnostic_code: databaseOrTransportCode } : {}),
    ...(error?.name === "AbortError" || error?.name === "TimeoutError" ? { interrupted: true } : {}),
  }
}

export function providerHttpError(status) {
  return Object.assign(new Error("Provider request rejected"), { code: "provider_http_error", status })
}

// The iOS history contract needs delivery and rendering fields. Internal
// task diagnostics and older stored parser excerpts stay on the server.
export function privateHistoryMetadata(metadata) {
  const exposed = ["clientMessageId", "replyToUserMessageId", "replyToClientMessageId",
    "privateChatTurn", "privateChatTurnState", "imageUrl", "imageUrls", "imageKinds",
    "fileName", "fileSize", "fileMimeType", "attachments", "voice", "userVoice",
    "proactive", "proactiveType", "proactiveTaskId", "proactiveActivityId"]
  return Object.fromEntries(exposed.filter(key => metadata?.[key] !== undefined)
    .map(key => [key, metadata[key]]))
}
