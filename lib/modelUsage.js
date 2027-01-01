import { randomUUID } from "node:crypto"
import { buildPromptCacheUsageLog } from "./promptCaching.js"

export const MODEL_USAGE_LOG_PREFIX = "AI TASK USAGE V2: "
const revision = /^[a-f0-9]{40}$/.test(process.env.VERCEL_GIT_COMMIT_SHA ?? "")
  ? process.env.VERCEL_GIT_COMMIT_SHA : null

export function knownUsageNumber(value) {
  if (typeof value !== "number" && (typeof value !== "string" || !value.trim())) return null
  const number = Number(value)
  return Number.isFinite(number) && number >= 0 ? number : null
}

export function normalizeModelUsage(usage) {
  const fields = buildPromptCacheUsageLog(usage ?? {})
  const inputTokens = knownUsageNumber(usage?.prompt_tokens ?? usage?.input_tokens)
  const outputTokens = knownUsageNumber(usage?.completion_tokens ?? usage?.output_tokens)
  const cacheReadTokens = knownUsageNumber(usage?.prompt_tokens_details?.cached_tokens)
  const cacheWriteTokens = knownUsageNumber(usage?.prompt_tokens_details?.cache_write_tokens)
  const cacheTotal = cacheReadTokens + cacheWriteTokens
  return {
    inputTokens, outputTokens, cacheReadTokens, cacheWriteTokens,
    normalInputTokensDerived: [inputTokens, cacheReadTokens, cacheWriteTokens].every(n => n !== null)
      && cacheTotal <= inputTokens ? inputTokens - cacheTotal : null,
    totalTokens: knownUsageNumber(fields.totalTokens ?? usage?.total_tokens),
    cost: knownUsageNumber(usage?.cost),
    upstreamInferenceCost: knownUsageNumber(fields.upstreamInferenceCost),
  }
}

// Only structured identifiers and numeric usage are read from provider data.
// Never emit request bodies, response text, error messages or provider request IDs.
function providerLabel(value) {
  return typeof value === "string" && /^[A-Za-z][A-Za-z0-9 ._-]{0,39}$/.test(value) ? value : null
}

function resolvedModel(value, requested) {
  return typeof value === "string" && typeof requested === "string"
    && value.startsWith(requested.split("/", 1)[0] + "/")
    && /^[a-zA-Z0-9][a-zA-Z0-9_/-]{0,63}\/[a-zA-Z0-9][a-zA-Z0-9_.:-]{0,99}$/.test(value)
    ? value : null
}

export async function observeModelRequest({
  provider, model, purpose, attemptKind = "primary", cache = null, readUsage = data => data?.usage,
}, run) {
  const startedAt = Date.now()
  let response, data
  let succeeded = false
  let usable = true
  try {
    const result = await run((received, payload, isUsable = true) => {
      response = received
      data = payload
      usable = isUsable
    })
    succeeded = true
    return result
  } finally {
    try {
      const usage = normalizeModelUsage(readUsage(data))
      // Only OpenRouter's reported USD participates in the actual-cost subtotal.
      if (provider !== "openrouter") usage.cost = null
      const outcome = succeeded && usable ? "succeeded" : !response ? "transport_unknown"
        : !response.ok ? "rejected" : "invalid_response"
      console.log(MODEL_USAGE_LOG_PREFIX + JSON.stringify({
        at: new Date(startedAt).toISOString(),
        event_id: randomUUID(),
        revision,
        request_purpose: purpose, provider, model, attempt_kind: attemptKind, outcome,
        route_provider: response?.ok && provider === "openrouter" ? providerLabel(data?.provider) : null,
        resolved_model: response?.ok && provider === "openrouter" ? resolvedModel(data?.model, model) : null,
        http_status: Number.isInteger(response?.status) ? response.status : null,
        duration_ms: Date.now() - startedAt,
        cost_status: usage.cost === null ? "unknown" : "reported",
        ...usage,
        ...(cache ? { cache } : {}),
      }))
    } catch {
      // Observability failure must never alter the provider result.
    }
  }
}

export function summarizeModelRequests(requests) {
  const outcomes = { succeeded: 0, rejected: 0, invalid_response: 0, transport_unknown: 0 }
  const attempts = { primary: 0, continuation: 0, repair: 0, retry: 0, unknown: 0 }
  const metrics = Object.fromEntries([
    "cost", "inputTokens", "normalInputTokensDerived", "cacheReadTokens", "cacheWriteTokens", "outputTokens",
  ].map(key => [key, { known: 0, total: null }]))
  let requestsWithCacheRead = 0
  for (const request of requests) {
    if (Object.hasOwn(outcomes, request.outcome)) outcomes[request.outcome]++
    const kind = Object.hasOwn(attempts, request.attempt_kind) ? request.attempt_kind : "unknown"
    attempts[kind]++
    for (const [key, metric] of Object.entries(metrics)) {
      const value = knownUsageNumber(request[key])
      if (value === null) continue
      metric.known++
      metric.total = (metric.total ?? 0) + value
    }
    if (request.cacheReadTokens > 0) requestsWithCacheRead++
  }
  return {
    requests: requests.length, outcomes, attempts, requestsWithCacheRead,
    metrics: Object.fromEntries(Object.entries(metrics).map(([key, value]) => [
      key, { ...value, unknown: requests.length - value.known },
    ])),
  }
}

export function describeChatCache({ priorReply, userMessageAt, model,
  coreCreatedAt, summaryUpdatedAt, epochPosition, priorUserTurns }) {
  const priorAt = Date.parse(priorReply?.created_at)
  const elapsed = Date.parse(userMessageAt) - priorAt
  const previousModel = priorReply?.metadata?.llmUsage?.model
  const changedAfter = value => Number.isFinite(priorAt) && Number.isFinite(Date.parse(value))
    ? Date.parse(value) > priorAt : null
  return {
    first_user_turn_in_window: Number.isInteger(priorUserTurns) ? priorUserTurns === 0 : null,
    prior_metered_reply_in_window: Boolean(priorReply),
    gap_bucket: !Number.isFinite(elapsed) || elapsed < 0 ? "unknown"
      : elapsed < 300000 ? "under_5m" : elapsed < 3600000 ? "5m_to_1h" : "at_least_1h",
    model_changed_in_window: previousModel ? previousModel !== model : null,
    core_created_since_reply: changedAfter(coreCreatedAt),
    summary_updated_since_reply: changedAfter(summaryUpdatedAt),
    history_epoch_position: Number.isInteger(epochPosition) ? epochPosition : null,
  }
}
