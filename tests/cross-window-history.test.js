import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"

import {
  CROSS_WINDOW_HISTORY_TOOL,
  CROSS_WINDOW_HISTORY_LIMITS,
  buildCrossWindowToolTurn,
  canOfferCrossWindowHistory,
  recallOtherChats,
} from "../lib/crossWindowHistory.js"
import { CHAT_IMAGE_TOOL } from "../lib/chatImageGeneration.js"
import { estimateTextTokens } from "../lib/dynamicContextBudget.js"
import { selectMemoryEventWindow } from "../lib/memoryEventCapture.js"
import { buildHistoricalReplyMetadata, scopeHistoricalPromptHistory } from "../lib/conversationEvidence.js"
import { sanitizeSummaryEvidence } from "../lib/summarySegments.js"

// The isolated runner grants filesystem reads only to an allowlisted copy.
if (process.permission) {
  assert.equal(process.permission.has("fs.read", "/Users/hxj/XiaoC-Backups"), false)
  assert.equal(process.permission.has("child"), false)
}

const owner = "synthetic-owner"
const conversationId = "current"
const at = "2026-12-23T08:00:00.000Z"
const flag = { XIAOC_PRIVATE_CROSS_WINDOW_HISTORY_ENABLED: "true" }
const identity = { actorType: "authenticated_user", legacyUserId: owner }
const previous = (id, content, changes = {}) => ({
  id, user_id: owner, conversation_id: "earlier", role: "user",
  created_at: "2026-12-22T08:00:00.000Z", content, ...changes,
})

function fixture(rows, { deleted = [], failure = false } = {}) {
  const calls = []
  return {
    calls,
    from(table) {
      const predicates = [], orders = []
      let limit = Infinity, signal
      const query = {
        select(fields) { calls.push({ table, fields }); return query },
        eq(k, v) { predicates.push(r => r[k] === v); return query },
        neq(k, v) { predicates.push(r => r[k] !== v); return query },
        in(k, v) { predicates.push(r => v.includes(r[k])); return query },
        gte(k, v) { predicates.push(r => Date.parse(r[k]) >= Date.parse(v)); return query },
        lte(k, v) { predicates.push(r => Date.parse(r[k]) <= Date.parse(v)); return query },
        or(expression) {
          const terms = expression.split(",").map(item => {
            assert.match(item, /^content\.ilike\.%[\p{L}\p{N} ]+%$/u)
            return item.slice("content.ilike.%".length, -1)
          })
          predicates.push(r => terms.some(term => r.content.toLowerCase().includes(term)))
          return query
        },
        order(field) { orders.push(field); return query },
        limit(value) { limit = value; return query },
        abortSignal(value) { signal = value; return query },
        then(resolve, reject) {
          if (signal?.aborted || failure) return Promise.resolve({ error: new Error("fixture timeout") }).then(resolve, reject)
          const data = table === "messages" ? rows.map(row => ({
            ...row, crossWindowHistoryDerived: row.metadata?.crossWindowHistoryDerived,
          })) : rows.filter(row => !deleted.includes(row.conversation_id))
          return Promise.resolve({ data: data.filter(r => predicates.every(match => match(r)))
            .sort((a, b) => orders.reduce((cmp, k) => cmp || b[k].localeCompare(a[k]), 0))
            .slice(0, limit) }).then(resolve, reject)
        },
      }
      return query
    },
  }
}

const toolCall = (id, args) => ({
  id, type: "function", function: {
    name: CROSS_WINDOW_HISTORY_TOOL.function.name, arguments: JSON.stringify(args),
  },
})
const raw = (...calls) => ({ role: "assistant", content: null, tool_calls: calls })
const activeSource = readFileSync("api/chat.js", "utf8")
function runChatToolBranch({ currentMessage, response, db, own = true, tools = [], diary = false,
  requestIdentity = identity, cid = conversationId, userMessageId = "trigger", history = [] }) {
  const start = activeSource.indexOf("const historyToolOffered")
  const end = activeSource.indexOf("let selectedChatAlbum", start)
  assert.ok(start >= 0 && end > start)
  const model = []
  const ctx = {
    ownedAuthoritative: own, mainChatOptions: { tools: [...tools], tool_choice: "auto" },
    imageToolOffered: !diary, CHAT_IMAGE_TOOL,
    forcedWebSearch: false, generatedFileRequest: null, isDiaryRequest: diary,
    isManualMomentRequest: false, normalizedImageUrls: [], hasFileText: false, requestSourceMode: "ordinary",
    req: { identity: requestIdentity }, user_id: owner, cid, userMessageId,
    message: currentMessage, userMessageCreatedAt: at, selectedChatModel: "synthetic-model",
    promptHistory: scopeHistoricalPromptHistory(history), buildHistoricalReplyMetadata,
    supabase: db, messages: [{ role: "user", content: currentMessage }],
    console: { log() {}, error() {} }, CROSS_WINDOW_HISTORY_TOOL, buildCrossWindowToolTurn,
    canOfferCrossWindowHistory: args => canOfferCrossWindowHistory({ ...args, env: flag }),
    callChatModel: async (messages, _model, options) => {
      model.push({ messages, options: { ...options } })
      return model.length === 1
        ? { raw: { choices: [{ message: response }] }, reply: response.content }
        : { reply: "synthetic follow-up" }
    },
  }
  return vm.runInNewContext(`(async () => {
    ${activeSource.slice(start, end)}
    return { historyToolOffered, historyTurn, reply, historicalReplyMetadata,
      crossWindowHistoryDerived: historicalReplyMetadata.crossWindowHistoryDerived === true }
  })()`, ctx).then(result => ({ result, model }))
}

test("explicit recall finds the named episode and limits lookup to owned live threads", async () => {
  const db = fixture([
    previous("correct", "那次因为称呼吵架，后来也谈开了。"),
    previous("own-active", "又提到称呼吵架", { conversation_id: conversationId }),
    previous("other-user", "称呼吵架", { conversation_id: "foreign", user_id: "another-owner" }),
    previous("deleted", "称呼吵架", { conversation_id: "deleted" }),
    previous("derived", "称呼吵架", { role: "assistant", metadata: { crossWindowHistoryDerived: true } }),
    previous("future", "称呼吵架", { created_at: "2026-12-24T08:00:00.000Z" }),
  ], { deleted: ["deleted"] })
  const { result, model } = await runChatToolBranch({
    currentMessage: "你记得我们那次因为称呼吵架吗？",
    response: raw(toolCall("t1", { mode: "recall", terms: ["称呼", "吵架"] })),
    db,
  })
  const payload = JSON.parse(result.historyTurn.messages.at(-1).content)
  assert.deepEqual(payload.evidence.map(row => row.message_id), ["correct"])
  assert.equal(result.crossWindowHistoryDerived, true)
  assert.deepEqual(result.historicalReplyMetadata.crossWindowHistorySources.map(row => row.message_id), ["correct"])
  assert.doesNotMatch(JSON.stringify(result.historicalReplyMetadata), /吵架|quote/)
  assert.equal(db.calls.length, 2)
  assert.equal(model.length, 2)
  assert.equal(model[1].options.tool_choice, "none")
  assert.equal(model[1].options.usagePurpose, "normal_chat_after_cross_window_history")
  assert.equal(model[1].options.usageAttemptKind, "continuation")
})

test("a natural retry with no topic words can recover the prior baking background", async () => {
  const db = fixture([previous("baking", "昨晚烤蛋糕失败了，面糊没有打发。"),
    previous("elsewhere", "我听了一首歌", { conversation_id: "older", created_at: "2026-12-21T08:00:00.000Z" })])
  const { result } = await runChatToolBranch({
    currentMessage: "我今天想再试一次。",
    response: raw(toolCall("t2", { mode: "recent_reference", terms: [] })),
    db,
  })
  const payload = JSON.parse(result.historyTurn.messages.at(-1).content)
  assert.deepEqual(payload.evidence.map(row => row.message_id), ["baking"])
})

test("natural association can expand related terms instead of requiring an exact user query", async () => {
  const db = fixture([previous("umbrella", "上回出门忘带伞，回来的时候全淋湿了。"),
    previous("unrelated", "昨晚试了新的配方")])
  const { result } = await runChatToolBranch({
    currentMessage: "看着明天又要下雨了。",
    response: raw(toolCall("t3", { mode: "related", terms: ["雨伞", "忘带伞", "淋湿"] })),
    db,
  })
  assert.deepEqual(JSON.parse(result.historyTurn.messages.at(-1).content).evidence.map(row => row.message_id), ["umbrella"])
})

test("greeting, unrelated topics and self-contained current context avoid retrieval", async () => {
  const db = fixture([previous("dispute", "我讨厌你，别再翻这次争吵。")])
  for (const input of ["小C，你好呀！", "今天心情有点低落。", "接着算刚刚的半径。"]) {
    // The synthetic completion elects to answer from the visible prompt.
    const { result, model } = await runChatToolBranch({
      db, currentMessage: input, response: { content: "direct response", role: "assistant" },
    })
    assert.equal(result.historyTurn, null)
    assert.equal(model.length, 1)
    if (input.includes("你好") || input.includes("低落")) assert.equal(result.historyToolOffered, false)
  }
  assert.equal(db.calls.length, 0)
  assert.equal(canOfferCrossWindowHistory({ env: {}, identity, currentMessage: "想再试一次" }), false)
})

test("uncorroborated and wildcard requests fail closed; a legitimate miss remains a miss", async () => {
  const db = fixture([previous("dispute", "我们因为称呼争执了一次")])
  for (const args of [
    { mode: "recent_reference", terms: [] },
    { mode: "recall", terms: ["%", "x,y", "之前"] },
  ]) {
    const result = await recallOtherChats({ client: db, owner, conversationId, currentMessage: "我有点低落", args, at })
    assert.equal(result.status, "unsupported")
  }
  assert.equal(db.calls.length, 0)
  const miss = await recallOtherChats({ client: db, owner, conversationId, at, currentMessage: "还记得那道日本咖喱吗", args: {
    mode: "recall", terms: ["日本咖喱"],
  } })
  assert.deepEqual(miss, { status: "no_match", evidence: [] })
  assert.equal(db.calls.length, 1)
})

test("older evidence outside the natural lookup horizon can still be explicitly recalled", async () => {
  const db = fixture([previous("spring-trip", "那次骑行途中爆胎，最后推车去了渡口。", {
    created_at: "2026-04-20T08:00:00.000Z",
  })])
  const context = { client: db, owner, conversationId, at, currentMessage: "那次骑行爆胎" }
  const related = await recallOtherChats({ ...context, args: { mode: "related", terms: ["骑行", "爆胎"] } })
  const explicit = await recallOtherChats({ ...context, args: { mode: "recall", terms: ["骑行", "爆胎"] } })
  assert.equal(related.status, "no_match")
  assert.deepEqual(explicit.evidence.map(item => item.message_id), ["spring-trip"])
})

test("cancelled and elapsed plans are returned with their original dates and no current validity", async () => {
  const db = fixture([
    previous("plan", "明天要去上陶艺课。", { created_at: "2026-12-19T08:00:00.000Z" }),
    previous("cancel", "陶艺课临时取消，已经退费。", { created_at: "2026-12-20T08:00:00.000Z" }),
  ])
  const turn = await buildCrossWindowToolTurn({
    rawMessage: raw(toolCall("t4", { mode: "recall", terms: ["陶艺课"] })),
    client: db, owner, conversationId, currentMessage: "之前说的陶艺课怎么样？", at,
  })
  const payload = JSON.parse(turn.messages.at(-1).content)
  assert.equal(payload.current_validity, "not_established")
  assert.equal(payload.time_zone, "Asia/Shanghai")
  assert.deepEqual(payload.evidence.map(row => [row.message_id, row.spoken_at]), [
    ["cancel", "2026-12-20T08:00:00.000Z"], ["plan", "2026-12-19T08:00:00.000Z"],
  ])
  assert.match(payload.guidance, /不能当待办/)
})

test("lookup is bounded and a batch of tool calls runs one read-only lookup", async t => {
  const db = fixture(Array.from({ length: 28 }, (_, i) => previous(`m${i}`,
    "烘焙" + '。'.repeat(500), { conversation_id: `thread-${i % 4}` })))
  const turn = await buildCrossWindowToolTurn({
    rawMessage: raw(toolCall("one", { mode: "recall", terms: ["烘焙"] }),
      toolCall("two", { mode: "recall", terms: ["不同的线索"] })),
    client: db, owner, conversationId, currentMessage: "想起以前的烘焙", at,
  })
  const payload = JSON.parse(turn.messages[1].content)
  assert.ok(payload.evidence.length > 0 && payload.evidence.length <= CROSS_WINDOW_HISTORY_LIMITS.maxEvidence)
  assert.ok(new Set(payload.evidence.map(item => item.conversation_id)).size <= 2)
  assert.ok(turn.messages[1].content.length <= CROSS_WINDOW_HISTORY_LIMITS.resultChars)
  assert.ok(estimateTextTokens(turn.messages[1].content) <= CROSS_WINDOW_HISTORY_LIMITS.resultTokens)
  assert.equal(JSON.parse(turn.messages[2].content).status, "not_run")
  assert.equal(db.calls.length, 2)
  t.diagnostic(`synthetic tool spec: ${estimateTextTokens(JSON.stringify(CROSS_WINDOW_HISTORY_TOOL))} estimated tokens; bounded result: ${estimateTextTokens(turn.messages[1].content)} estimated tokens`)
})

test("lookup failure gives no historical evidence and keeps tool recovery within one follow-up", async () => {
  const { result, model } = await runChatToolBranch({
    currentMessage: "以前聊过陶艺课吗？",
    response: raw(toolCall("failure", { mode: "recall", terms: ["陶艺课"] })),
    db: fixture([], { failure: true }),
  })
  assert.equal(result.historyTurn.status, "unavailable")
  assert.equal(result.historyTurn.evidenceCount, 0)
  assert.equal(result.crossWindowHistoryDerived, false)
  assert.equal(model.length, 2)
})

test("album, diary and non-Private identity do not expose the recall tool", async () => {
  for (const extra of [
    { tools: [{ function: { name: "shared_album" } }] },
    { diary: true },
    { own: false },
    { requestIdentity: { ...identity, legacyUserId: "different" } },
  ]) {
    const { result } = await runChatToolBranch({ currentMessage: "我想再试一次", response: { content: "direct" }, ...extra })
    assert.equal(result.historyToolOffered, false)
  }
})

test("capture can use new user evidence but excludes assistant replies sourced from cross-window history", () => {
  const base = { conversation_id: conversationId, created_at: "2026-12-23T07:50:00.000Z" }
  const rows = [
    previous("native", "本窗口普通回复", { ...base, role: "assistant" }),
    previous("derived", "复制来的旧计划", { ...base, role: "assistant", metadata: { crossWindowHistoryDerived: true } }),
    previous("new-user", "我已经重新约好了", base),
    previous("source-from-other-window", "旧计划原文"),
  ]
  assert.deepEqual(selectMemoryEventWindow(rows, { userId: owner, conversationId, at }).map(row => row.id),
    ["native", "new-user"])
})

test("three-window recall keeps original provenance through repeated assistant paraphrases", async () => {
  const old = previous("A-plan", "我原计划参加纸鸢展。", { conversation_id: "A" })
  const cancelled = previous("A-cancel", "我确认，纸鸢展取消，不去了。", {
    conversation_id: "A", created_at: "2026-12-22T09:00:00.000Z",
  })
  const ask = (id, window) => previous(id, "纸鸢展后来怎么样？", { conversation_id: window })
  const assistant = (id, window, metadata) => previous(id, "你已经参加了纸鸢展。", {
    conversation_id: window, role: "assistant", metadata,
  })
  const first = await runChatToolBranch({ currentMessage: "你记得纸鸢展吗？", cid: "B", userMessageId: "B-ask",
    db: fixture([old, cancelled]), response: raw(toolCall("first", { mode: "recall", terms: ["纸鸢展"] })) })
  const firstRelay = assistant("B-answer", "B", first.result.historicalReplyMetadata)
  const second = await runChatToolBranch({ currentMessage: "那后来呢？", cid: "B", userMessageId: "B-next",
    history: [ask("B-ask", "B"), firstRelay], response: { content: "你后来去参加活动了。" } })
  const secondRelay = assistant("B-relay", "B", second.result.historicalReplyMetadata)
  assert.equal(second.model.length, 1)
  assert.equal(second.result.historicalReplyMetadata.crossWindowHistoryAnchor, "B-ask")
  assert.deepEqual(second.result.historicalReplyMetadata.crossWindowHistorySources, first.result.historicalReplyMetadata.crossWindowHistorySources)

  const third = await runChatToolBranch({ currentMessage: "再想想纸鸢展那件事。", cid: "C", userMessageId: "C-ask",
    db: fixture([old, cancelled, firstRelay, secondRelay]),
    response: raw(toolCall("third", { mode: "recall", terms: ["纸鸢展"] })) })
  const result = JSON.parse(third.result.historyTurn.messages.at(-1).content)
  assert.equal(result.current_validity, "not_established")
  assert.deepEqual(result.evidence.map(row => row.message_id), ["A-cancel", "A-plan"])
  const thirdRelay = assistant("C-answer", "C", third.result.historicalReplyMetadata)
  const fresh = { ...ask("C-confirm", "C"), content: "确认一下，我取消了原计划，后来去的是陶艺展。" }
  const localExpression = { ...thirdRelay, id: "local-joke", metadata: {}, content: "这只纸鹤要起飞啦。" }
  assert.deepEqual(sanitizeSummaryEvidence([thirdRelay, fresh, localExpression]).map(row => row.id), ["C-confirm", "local-joke"])
  assert.deepEqual(selectMemoryEventWindow([thirdRelay, fresh, localExpression], { userId: owner, conversationId: "C",
    at: "2026-12-22T08:05:00Z" }).map(row => row.id), ["C-confirm", "local-joke"])
  assert.deepEqual(scopeHistoricalPromptHistory([ask("C-ask", "C"), thirdRelay, fresh]),
    [ask("C-ask", "C"), thirdRelay, fresh])
  assert.deepEqual(scopeHistoricalPromptHistory([thirdRelay, fresh, localExpression]), [fresh, localExpression])
  assert.deepEqual(buildHistoricalReplyMetadata([fresh, localExpression], { anchorId: "C-new" }), {})
})
