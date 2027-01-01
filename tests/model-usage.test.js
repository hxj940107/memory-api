import assert from "node:assert/strict"
import { spawnSync } from "node:child_process"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { buildSavedMainChatUsage, summarizeSavedChatUsage } from "../lib/chatUsageSummary.js"
import { describeChatCache, MODEL_USAGE_LOG_PREFIX, normalizeModelUsage, observeModelRequest, summarizeModelRequests } from "../lib/modelUsage.js"
import { providerHttpError, privateErrorFields } from "../lib/privateDiagnostics.js"
import { normalizeAssistantOutput } from "../lib/assistantOutput.js"

test("each observed provider attempt yields one structured record and preserves returns and failures", async t => {
  const log = t.mock.method(console, "log", () => {})
  const metadata = { provider: "openrouter", model: "fixture/model", purpose: "fixture_turn" }
  const safeUsage = { prompt_tokens: 400, completion_tokens: 20, cost: 0,
    prompt_tokens_details: { cached_tokens: 250, cache_write_tokens: 50 } }
  const secret = "synthetic-private-provider-data"
  const response = { ok: true, status: 200 }
  const result = await observeModelRequest(metadata, async observe => {
    observe(response, { usage: safeUsage, provider: "Fixture Route", choices: [{ content: secret }] })
    return secret
  })
  assert.equal(result, secret)
  const transportError = new Error(secret)
  await assert.rejects(observeModelRequest({ ...metadata, attemptKind: "retry" }, async () => {
    throw transportError
  }), error => error === transportError)
  await assert.rejects(observeModelRequest({ ...metadata, attemptKind: "repair" }, async observe => {
    observe({ ok: false, status: 429 }, { usage: { cost: 0.01 }, error: { message: secret } })
    throw new Error(secret)
  }))
  await observeModelRequest({ ...metadata, attemptKind: "continuation" }, async observe => {
    observe(response, { usage: { cost: null }, reasoning: secret }, false)
  })
  const lines = log.mock.calls.map(call => call.arguments[0])
  assert.doesNotMatch(lines.join(""), /synthetic-private-provider-data/)
  const events = lines.map(line => JSON.parse(line.slice(MODEL_USAGE_LOG_PREFIX.length)))
  assert.equal(new Set(events.map(event => event.event_id)).size, 4)
  assert.deepEqual(events.map(event => event.outcome), ["succeeded", "transport_unknown", "rejected", "invalid_response"])
  assert.deepEqual(events.map(event => event.cost), [0, null, 0.01, null])
  assert.equal(events[0].normalInputTokensDerived, 100)
  assert.equal(events[0].route_provider, "Fixture Route")
  assert.equal(events[2].http_status, 429)
  const counts = summarizeModelRequests(events)
  assert.deepEqual(counts.attempts, { primary: 1, continuation: 1, repair: 1, retry: 1, unknown: 0 })
  assert.deepEqual(counts.metrics.cost, { known: 2, total: 0.01, unknown: 2 })

  const exported = [lines[0], JSON.stringify({ message: lines[1] }), lines[0], "unrelated log", lines[2], lines[3]]
  const report = spawnSync(process.execPath, ["scripts/summarize-private-model-usage.mjs", "7"], {
    encoding: "utf8", input: exported.join("\n"),
  })
  assert.equal(report.status, 0, report.stderr)
  assert.deepEqual(JSON.parse(report.stdout).observed, counts)
})

test("unknown cache components or invalid totals cannot become normal input or a zero subtotal", () => {
  assert.equal(normalizeModelUsage({ prompt_tokens: 20, prompt_tokens_details: { cached_tokens: 10 } }).normalInputTokensDerived, null)
  assert.equal(normalizeModelUsage({ prompt_tokens: 20, prompt_tokens_details: { cached_tokens: 30, cache_write_tokens: 0 } }).normalInputTokensDerived, null)
  assert.equal(normalizeModelUsage({ input_tokens: 15, output_tokens: 0 }).inputTokens, 15)
  assert.equal(normalizeModelUsage({ cost: false }).cost, null)
  assert.deepEqual(summarizeModelRequests([{}]).metrics.cost, { known: 0, unknown: 1, total: null })
})

test("log failure cannot replace a successful provider result or its original error", async t => {
  t.mock.method(console, "log", () => { throw new Error("fixture log unavailable") })
  const metadata = { provider: "openrouter", model: "fixture/model", purpose: "fixture" }
  assert.equal(await observeModelRequest(metadata, async () => "synthetic"), "synthetic")
  const error = new Error("fixture transport unavailable")
  await assert.rejects(observeModelRequest(metadata, async () => { throw error }), thrown => thrown === error)
})

test("saved turn usage counts each continuation, separates subtotal coverage and preserves legacy rows", () => {
  const usage = buildSavedMainChatUsage([
    { model: "fixture", request_purpose: "normal_chat", usage: { prompt_tokens: 40, cost: 0.01 } },
    { model: "fixture", request_purpose: "normal_chat_after_cross_window_history", usage: {} },
  ], "fixture")
  assert.equal(usage.cost, null)
  assert.equal(usage.prompt_tokens, null)
  const summary = summarizeSavedChatUsage([
    { id: "latest", usage },
    { id: "legacy-single", usage: { prompt_tokens: 0, cost: "0.02" } },
    { id: "legacy-multiple", usage: { request_count: 3, cost: 0.03 } },
    { id: "over-limit", usage: { cost: 99 } },
  ], { userMessageCount: 8, maxRecords: 3 })
  assert.equal(summary.userMessageCount, 8)
  assert.equal(summary.meteredAssistantMessageCount, 3)
  assert.equal(summary.requestCount, 6)
  assert.equal(summary.last24hCost, 0.06)
  assert.equal(summary.latest.costSource, "unknown")
  assert.equal(summary.latest.costUsd, null)
  assert.equal(summary.coverage.limited, true)
  assert.equal(summary.coverage.legacyUnallocatedRequestCount, 3)
  assert.deepEqual(summary.usage.metrics.inputTokens, { known: 2, total: 40, unknown: 1 })
})

test("cache evidence reports bounded same-window signals without identifiers", () => {
  const context = describeChatCache({
    priorReply: { id: "not-logged", created_at: "2026-12-31T11:00:00Z", metadata: { llmUsage: { model: "fixture/old" } } },
    userMessageAt: "2026-12-31T11:05:00Z", model: "fixture/new",
    coreCreatedAt: "2026-12-31T10:40:00Z", summaryUpdatedAt: "2026-12-31T11:03:00Z", epochPosition: 2, priorUserTurns: 3,
  })
  assert.deepEqual(context, {
    first_user_turn_in_window: false, prior_metered_reply_in_window: true, gap_bucket: "5m_to_1h", model_changed_in_window: true,
    core_created_since_reply: false, summary_updated_since_reply: true, history_epoch_position: 2,
  })
  assert.equal(describeChatCache({}).gap_bucket, "unknown")
  assert.equal(describeChatCache({ priorUserTurns: 0 }).first_user_turn_in_window, true)
})

test("regular summary updates retain validation evidence and provider failures remain intact", async t => {
  const code = readFileSync("api/update-summary.js", "utf8")
  const start = code.indexOf("async function updateSummaryWithClaude(")
  const end = code.indexOf("\n}", code.indexOf("async function summarizeBatch(", start)) + 2
  const logs = t.mock.method(console, "log", () => {})
  const user = { role: "user", content: "synthetic evidence" }
  let failure = false
  const run = vm.runInNewContext(`${code.slice(start, end)}\nsummarizeBatch`, {
    observeModelRequest, providerHttpError, privateErrorFields, normalizeAssistantOutput,
    buildSummaryMessages: (_old, batch) => [{ role: "user", content: batch }],
    buildClaudeRequest: value => value, SUMMARY_OUTPUT_MAX_TOKENS: 1800,
    AI_ENDPOINTS: {}, AI_MODELS: { summary: "fixture" }, process: { env: {} },
    console: { error() {} },
    validateSummarySemantics({ userMessages }) {
      assert.equal(userMessages[0], user)
      return { valid: true }
    },
    fetch: async () => failure ? new Response("{}", { status: 429 })
      : new Response(JSON.stringify({ choices: [{ message: { content: "synthetic summary" } }] })),
  })
  const batch = { formatted: ["synthetic data"], messages: [user] }
  assert.equal(await run("", batch), "synthetic summary")
  failure = true
  await assert.rejects(run("", batch), { code: "provider_http_error", status: 429 })
  assert.deepEqual(logs.mock.calls.map(call => JSON.parse(call.arguments[0].slice(MODEL_USAGE_LOG_PREFIX.length)).outcome),
    ["succeeded", "rejected"])
})
