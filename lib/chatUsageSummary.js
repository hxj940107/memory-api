import { knownUsageNumber, normalizeModelUsage, summarizeModelRequests } from "./modelUsage.js"

export function buildSavedMainChatUsage(calls, model) {
  const requests = calls.map(call => {
    const usage = normalizeModelUsage(call.usage)
    return {
      request_purpose: call.request_purpose, model: call.model, ...usage,
      prompt_tokens: usage.inputTokens,
      completion_tokens: usage.outputTokens,
      total_tokens: usage.totalTokens,
    }
  })
  const sumComplete = key => requests.every(item => item[key] !== null)
    ? requests.reduce((sum, item) => sum + item[key], 0) : null
  return {
    request_purpose: "normal_chat", model, request_count: requests.length,
    prompt_tokens: sumComplete("prompt_tokens"),
    completion_tokens: sumComplete("completion_tokens"),
    total_tokens: sumComplete("total_tokens"),
    cost: sumComplete("cost"),
    requests,
  }
}

function storedRequest(usage) {
  return {
    request_purpose: usage.request_purpose || "legacy_chat",
    outcome: "succeeded",
    attempt_kind: "unknown",
    cost: knownUsageNumber(usage.cost),
    inputTokens: knownUsageNumber(Object.hasOwn(usage, "inputTokens") ? usage.inputTokens : usage.prompt_tokens),
    outputTokens: knownUsageNumber(Object.hasOwn(usage, "outputTokens") ? usage.outputTokens : usage.completion_tokens),
    totalTokens: knownUsageNumber(Object.hasOwn(usage, "totalTokens") ? usage.totalTokens : usage.total_tokens),
    normalInputTokensDerived: usage.normalInputTokensDerived,
    cacheReadTokens: usage.cacheReadTokens,
    cacheWriteTokens: usage.cacheWriteTokens,
  }
}

export function summarizeSavedChatUsage(rows, { userMessageCount = null, maxRecords = 240 } = {}) {
  const records = rows.slice(0, maxRecords).flatMap(row => {
    const usage = row.usage
    return usage && typeof usage === "object" && !Array.isArray(usage) ? [{ row, usage }] : []
  })
  let legacyRequestCount = 0
  let legacyKnownSubtotal = null
  let legacyUnallocatedRequestCount = 0
  const requests = records.flatMap(({ usage }) => {
    if (Array.isArray(usage.requests) && usage.requests.length) {
      return usage.requests.filter(item => item && typeof item === "object" && !Array.isArray(item)).map(storedRequest)
    }
    const recordedCount = knownUsageNumber(usage.request_count)
    const count = Number.isInteger(recordedCount) && recordedCount > 0 ? recordedCount : 1
    legacyRequestCount += count
    if (count === 1) return [storedRequest(usage)]
    legacyUnallocatedRequestCount += count
    const cost = knownUsageNumber(usage.cost)
    if (cost !== null) legacyKnownSubtotal = (legacyKnownSubtotal ?? 0) + cost
    return []
  })
  const breakdown = summarizeModelRequests(requests)
  const first = records[0]
  const latest = first ? {
    id: String(first.row.id),
    createdAt: first.row.created_at,
    model: String(first.usage.model || "unknown"),
    promptTokens: knownUsageNumber(first.usage.prompt_tokens ?? first.usage.inputTokens) ?? 0,
    completionTokens: knownUsageNumber(first.usage.completion_tokens ?? first.usage.outputTokens) ?? 0,
    totalTokens: knownUsageNumber(first.usage.total_tokens ?? first.usage.totalTokens) ?? 0,
    costUsd: knownUsageNumber(first.usage.cost),
    costSource: knownUsageNumber(first.usage.cost) === null ? "unknown" : "actual",
  } : null
  const detailedCost = breakdown.metrics.cost.total
  return {
    last24hCost: detailedCost === null && legacyKnownSubtotal === null ? null
      : (detailedCost ?? 0) + (legacyKnownSubtotal ?? 0),
    latest,
    requestCount: requests.length + legacyUnallocatedRequestCount,
    userMessageCount,
    meteredAssistantMessageCount: records.length,
    coverage: { source: "saved_main_chat", limited: rows.length > maxRecords,
      legacyRequestCount, legacyKnownSubtotal, legacyUnallocatedRequestCount },
    usage: breakdown,
  }
}
