import assert from "node:assert/strict"
import test from "node:test"
import { buildCachedPromptMessages } from "../lib/promptCaching.js"
import { evaluateContextCandidates } from "../lib/contextEligibility.js"
import { formatCurrentAddressPreferences } from "../lib/privateCurrentMemory.js"
import { sanitizeSummaryEvidence } from "../lib/summarySegments.js"
import {
  buildSharedContextUpdatePrompt, emptySharedWorkingContext,
  parseSharedContextUpdate, shouldUpdateSharedContext,
} from "../lib/sharedContext.js"

test("history-derived assistant claims remain out of summary and project evidence", () => {
  const derived = {
    id: "old", role: "assistant", content: "另一窗口的原方案已经生效。",
    metadata: { crossWindowHistoryDerived: true },
  }
  const confirmed = { id: "new", role: "user", content: "我确认，原方案已经取消。" }
  const messages = [derived, confirmed]
  const previous = emptySharedWorkingContext()
  previous.progress = derived.content
  previous.source_message_ids = [derived.id]
  previous.field_sources.progress = [derived.id]
  const shared = { id: "synthetic", title: "合成计划", working_context: previous }
  assert.deepEqual(sanitizeSummaryEvidence(messages), [confirmed])
  assert.equal(shouldUpdateSharedContext([derived], { force: true }).shouldUpdate, false)
  const prompt = buildSharedContextUpdatePrompt(shared, messages)
  assert.doesNotMatch(prompt, /另一窗口的原方案已经生效/)
  assert.match(prompt, /我确认，原方案已经取消/)
  assert.equal(parseSharedContextUpdate(JSON.stringify({
    progress: derived.content, field_sources: { progress: [derived.id] },
  }), previous, messages, "B"), null)
  const result = parseSharedContextUpdate(JSON.stringify({
    progress: confirmed.content, field_sources: { progress: [confirmed.id] },
  }), previous, messages, "B")
  assert.equal(result.progress, confirmed.content)
  assert.deepEqual(result.source_message_ids, [confirmed.id])
  assert.equal(result.conversation_checkpoints.B, confirmed.id)
})

test("assistant conjecture may remain a view or question but cannot update shared facts", () => {
  const assistant = { id: "guess", role: "assistant", content: "我猜已订好展馆，可以开始布展。" }
  const previous = emptySharedWorkingContext()
  assert.equal(parseSharedContextUpdate(JSON.stringify({
    progress: "已订好展馆", field_sources: { progress: [assistant.id] },
  }), previous, [assistant], "C"), null)
  const expression = parseSharedContextUpdate(JSON.stringify({
    open_questions: ["是否订好展馆？"], xiaoc_views: ["可以开始考虑布展"],
    field_sources: { open_questions: [assistant.id], xiaoc_views: [assistant.id] },
  }), previous, [assistant], "C")
  assert.deepEqual(expression.xiaoc_views, ["可以开始考虑布展"])
  const confirmed = { id: "confirmed", role: "user", content: "我已重新确认，展馆已经预订。" }
  const update = parseSharedContextUpdate(JSON.stringify({
    progress: "已经预订展馆", field_sources: { progress: [assistant.id, confirmed.id] },
  }), previous, [assistant, confirmed], "C")
  assert.equal(update.progress, "已经预订展馆")
})

test("only equal statements are suppressed across memory layers", () => {
  for (const pair of [
    ["她以后希望被叫小企鹅", "她以后不希望被叫小企鹅"],
    ["她答应带伞", "小C答应带伞"],
    ["她决定周五照常出发", "她决定周五取消出发"],
    ["她周五去上海", "她周六去上海"],
    ["她说要取消", "她说「要取消？」"],
  ]) {
    const [content, other] = pair
    for (const key of ["coreTexts", "recentTexts", "activeTexts", "summaryTexts"]) {
      const result = evaluateContextCandidates([{ content }], { [key]: [other] })
      assert.equal(result.injected.length, 1, key)
    }
    assert.equal(evaluateContextCandidates([{ content }, { content: other }]).injected.length, 2)
    assert.equal(evaluateContextCandidates([{ content }, { content: content + "。" }]).injected.length, 1)
  }
})

test("address projection is compact, directional and independent of the chat query", () => {
  const address = {
    address_user: { state: "inactive", content: "已撤销的旧称呼" },
    address_companion: { state: "active", id: "new", content: "她长期称小C为小企鹅。" },
    unrelated: { state: "active", content: "不常驻注入的其他偏好" },
  }
  const base = buildCachedPromptMessages({
    persona: "合成身份",
    dynamicContext: formatCurrentAddressPreferences(address),
  })
  for (const userText of ["嗯", "早上好"]) {
    const body = JSON.stringify([...base, { role: "user", content: userText }])
    assert.match(body, /小C怎么称呼她：当前无可用设定/)
    assert.match(body, /她长期称小C为小企鹅/)
    assert.doesNotMatch(body, /已撤销的旧称呼|不常驻注入的其他偏好/)
  }
  assert.equal(formatCurrentAddressPreferences({}), "")
  assert.doesNotMatch(formatCurrentAddressPreferences({
    address_user: { state: "active", content: "旧称呼".repeat(200) },
  }), /旧称呼旧称呼/)
})

test("metadata RPC errors never fall back to replacing the message document", async () => {
  const { mergeMessageMetadata } = await import("../lib/conversationPersistence.js")
  const patch = { sharedContext: { id: "synthetic" } }
  let calls = 0
  const error = new Error("synthetic write failure")
  const client = {
    rpc: async (name, args) => {
      calls += 1
      assert.equal(name, "xiaoc_merge_message_metadata")
      assert.deepEqual(args, {
        p_user_id: "user", p_conversation_id: "A", p_message_id: "assistant",
        p_role: "assistant", p_patch: patch,
      })
      return { error }
    },
    from: () => assert.fail("metadata must not be read or replaced by the caller"),
  }
  await assert.rejects(mergeMessageMetadata(client, {
    userId: "user", conversationId: "A", messageId: "assistant", role: "assistant", patch,
  }), error)
  assert.equal(calls, 1)
})
