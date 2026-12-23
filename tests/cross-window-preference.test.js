import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { judgeMemory, verifyCanonicalGrounding } from "../lib/memoryJudge.js"
import { runXiaoCMemoryNativeCapture } from "../lib/xiaocMemoryNativeCapture.js"
import { readSyncedOwnedCoreSnapshot, hashCoreMemorySnapshot } from "../lib/coreMemorySnapshot.js"
import { buildCachedPromptMessages } from "../lib/promptCaching.js"
import { MAIN_CHAT_FIXED_RULES } from "../lib/mainChatFixedRules.js"
import {
  isPrivateCurrentMemoryEnabled, PRIVATE_CURRENT_MEMORY_REPLY_RULES,
} from "../lib/privateCurrentMemory.js"

const id = "23890000-0000-4000-8000-000000000001"
const target = "23890000-0000-4000-8000-000000000002"
const previousId = "23890000-0000-4000-8000-000000000003"
const at = "2026-01-01T11:00:00Z"
const ledgers = utterance => [
  { id: previousId, role: "user", content: "别用木星这个称呼。", created_at: at },
  { id, role: "user", content: utterance, created_at: at },
]
const policyEnv = {
  XIAOC_PRIVATE_CURRENT_MEMORY_ENABLED: "true", XIAOC_MEMORY_AUTHORITY_MODE: "owned_authoritative",
  XIAOC_MEMORY_NATIVE_CAPTURE_ENABLED: "true",
}
const catalog = { version: "a".repeat(64), items: [{ id: target, content: "她喜欢我用木星称呼她。" }] }
const response = value => ({ ok: true, json: async () => ({ choices: [{ message: { content: JSON.stringify(value) } }] }) })

async function runIntent(utterance, intent, { expired = false, sourceId = id, matched = target } = {}) {
  const sources = ledgers(utterance)
  const evidence = sources.find(source => source.id === sourceId)
  let lookups = 0, grounding = 0
  const result = await judgeMemory(utterance, {
    currentMessageId: id, allowedUserSources: sources,
    eventContext: { messages: sources, events: [], expired },
    preferenceCatalog: async () => { lookups++; return catalog },
    fetchImpl: async () => response({
      save: true, action: "save", category: "relationship_preference", memory_type: "preference",
      content: "她希望我以后用海王星称呼她。", event_start_message_id: sourceId,
      sources: [{ source_message_id: sourceId, source_role: "user", evidence_text: evidence.content, evidence_type: "correction" }],
      preference_intent: intent, preference_slot: "address_user",
    }),
    groundingVerifier: async candidate => {
      grounding++
      assert.equal(candidate.preference_current_id, id)
      assert.equal(candidate.preference_catalog, catalog)
      return { supported: true, reason_code: "SUPPORTED", preference_target_id: matched }
    },
  })
  return { result, lookups, grounding, sources }
}

test("obvious venting is rejected, and uncertainty is deferred without fetching preferences", async () => {
  for (const [phrase, intent, expected] of [
    ["真烦你，以后别叫我木星了。", "venting", "reject"],
    ["以后别叫我木星了，我现在有点乱。", "unclear", "defer"],
  ]) {
    const { result, lookups, grounding } = await runIntent(phrase, intent)
    assert.equal(result.save, false)
    assert.equal(result.action, expected)
    assert.equal(lookups + grounding, 0)
  }
})

test("an angry but unambiguous long-term change reuses the existing grounding call", async () => {
  const { result, lookups, grounding } = await runIntent("我确实很生气，但称呼这事是认真的。以后就叫我海王星。", "durable")
  assert.equal(lookups, 1)
  assert.equal(grounding, 1)
  assert.equal(result.save, true)
  assert.deepEqual(result.preference, { intent: "durable", slot: "address_user", target_id: target, catalog_version: catalog.version })
})

test("expiry, old evidence, and an invented replacement ID cannot promote a preference", async () => {
  const [expired, old, invented] = await Promise.all([
    runIntent("算了，我不想聊。", "durable", { expired: true }),
    runIntent("我们先聊别的。", "durable", { sourceId: previousId }),
    runIntent("称呼我海王星吧。", "durable", { matched: "not-in-catalog" }),
  ])
  assert.equal(expired.result.action, "reject")
  assert.equal(expired.lookups, 0)
  assert.equal(old.result.action, "defer")
  assert.equal(old.lookups, 0)
  assert.equal(invented.result.action, "defer")
})

test("the real grounding prompt checks durable intent, target scope and full sources", async () => {
  const evidence = { evidence_type: "assertion", evidence_text: "我认真决定以后用海王星。" }
  await verifyCanonicalGrounding({
    memory_type: "preference", content: "她希望以后被称为海王星。", provenance: evidence,
    grounding_sources: [{ content: evidence.evidence_text }], grounding_context: [],
    preference_catalog: catalog, preference_slot: "address_user", preference_current_id: id,
  }, { fetchImpl: async (_url, options) => {
    const prompt = JSON.parse(options.body).messages.at(-1).content
    assert.match(prompt, /气话、反讽、仅当时有效/)
    assert.match(prompt, /多个可能目标/)
    assert.ok(prompt.includes(id) && prompt.includes(target))
    return response({ supported: true, reason_code: "SUPPORTED", preference_target_id: target })
  } })
})

test("the write path uses the guarded RPC and skips absent durable metadata", async () => {
  const { result, sources } = await runIntent("以后叫我海王星。", "durable")
  const calls = []
  const args = {
    client: { rpc: async (name, params) => { calls.push([name, params]); return { data: null } } },
    trustedUserId: "user", requestedUserId: "user", currentConversationId: "local-synthetic",
    currentMessageId: id, env: policyEnv, logger: {},
    sourceMessages: sources.map(source => ({ ...source, user_id: "user", conversation_id: "local-synthetic" })),
  }
  const { preference: _omit, ...oldResult } = result
  assert.equal((await runXiaoCMemoryNativeCapture({ ...args, judgeResult: oldResult })).outcome, "skipped")
  assert.equal(calls.length, 0)
  const attempt = await runXiaoCMemoryNativeCapture({ ...args, judgeResult: result })
  assert.equal(calls.length, 1)
  assert.equal(calls[0][0], "xiaoc_memory_capture_current_preference")
  assert.equal(calls[0][1].p_preference.target_id, target)
  assert.equal(attempt.reason_code, "PREFERENCE_NO_NEW_EDITION")
})

test("Owned Core accepts the last-unpin state only with an authenticated empty manifest", () => {
  const row = {
    owned_core_memory_snapshot: "", owned_core_memory_snapshot_hash: hashCoreMemorySnapshot(""),
    owned_core_memory_sources: [], owned_core_memory_snapshot_created_at: at,
  }
  const core = readSyncedOwnedCoreSnapshot(row)
  assert.equal(core.empty, true)
  assert.deepEqual(core.sourceMemoryIds, [])
  assert.throws(() => readSyncedOwnedCoreSnapshot({ ...row, owned_core_memory_sources: [{}] }))
})

test("reply guidance is independent of the writer and treats Recent, Summary and recall as historical", () => {
  assert.equal(isPrivateCurrentMemoryEnabled({}), false)
  assert.equal(isPrivateCurrentMemoryEnabled(policyEnv), true)
  const source = readFileSync("api/chat.js", "utf8")
  assert.match(source, /currentMemoryEnabled\s*\? `\$\{MAIN_CHAT_FIXED_RULES\}.*PRIVATE_CURRENT_MEMORY_REPLY_RULES/)
  assert.match(PRIVATE_CURRENT_MEMORY_REPLY_RULES, /Recent、Summary、Active Context 和跨窗口引文/)
  assert.match(PRIVATE_CURRENT_MEMORY_REPLY_RULES, /有冲突时不恢复旧值/)
  assert.ok(source.indexOf("let llm = await callLLM(messages") < source.indexOf("await runMemoryEventCapture("))
  const build = foldedHistory => buildCachedPromptMessages({
    persona: "synthetic persona", relationshipContract: "synthetic relationship",
    coreMemorySnapshot: "当前称呼海王星", fixedRules: `${MAIN_CHAT_FIXED_RULES}\n\n${PRIVATE_CURRENT_MEMORY_REPLY_RULES}`,
    foldedHistory, history: [{ role: "user", content: "从前叫我木星" }],
  })
  const recent = build("旧摘要：从前叫木星")
  assert.match(JSON.stringify(recent[0]), /当前称呼海王星.*有冲突时不恢复旧值/)
  assert.match(JSON.stringify(recent.slice(1)), /旧摘要.*从前叫我木星/)
  assert.deepEqual(recent[0], build("其他窗口的合成摘要")[0])
})
