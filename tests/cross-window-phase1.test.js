import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { stripTypeScriptTypes } from "node:module"
import test from "node:test"
import vm from "node:vm"

import { normalizeActiveConversationContext, formatActiveConversationContext } from "../lib/activeConversationContext.js"
import { recordLastConversation } from "../lib/lastConversationState.js"
import { buildCachedPromptMessages } from "../lib/promptCaching.js"
import { normalizeProactiveAttentionCandidates } from "../lib/proactiveAttentionCandidates.js"
import { commitProactiveContact, isUnknownProactiveDelivery } from "../lib/proactiveContact.js"
import { queryFixture } from "./helpers/queryFixture.js"

const mobileSource = readFileSync("mobile/XiaoC/src/app/chat.tsx", "utf8")
const serverSource = readFileSync("api/chat.js", "utf8")
const deferred = () => Promise.withResolvers()
const ref = current => ({ current })

function mobileFunction(name, context) {
  const start = mobileSource.indexOf(`  const ${name} =`)
  const end = mobileSource.indexOf("\n  };", start + 1)
  assert.ok(start >= 0 && end > start)
  const script = stripTypeScriptTypes(mobileSource.slice(start, end + 5))
  return vm.runInNewContext(`${script}\n${name}`, context)
}

function chatView(postJson, overrides = {}) {
  const state = { messages: [], localWrites: [], notices: [], typing: false }
  const ctx = {
    getOrCreateConversationId: () => ctx.conversationIdRef.current,
    conversationIdRef: ref("A"),
    conversationViewRef: ref(1),
    audioLifecycleMountedRef: ref(true),
    historySyncFocusedRef: ref(true),
    pendingReplyClientIdRef: ref(null),
    statusProbeClientIdRef: ref(null),
    conversationTitleInitializedRef: ref(true),
    latestCloudMessageIdRef: ref(null),
    APP_USER_ID: "fixture-owner",
    console: { log() {} },
    postJson,
    getSelectedChatModel: async () => ({ id: "fixture-model" }),
    setDeliveryNotice: notice => state.notices.push(notice),
    setIsTyping: value => { state.typing = value },
    setMessages: update => { state.messages = update(state.messages) },
    scrollToLatestMessage() {},
    setTimeout: () => null,
    clearTimeout() {},
    saveLocalLastConversation: async id => { state.localWrites.push(id) },
    saveChatUsageFromResponse: async () => {},
    reconcileLocalMessageCloudId: messages => messages,
    parseTreeholeDraft: () => null,
    getValidCloudMessageId: id => id,
    hydrateGeneratedImageAttachments: async () => [],
    upsertCloudMessage: (messages, message) => [...messages, message],
    ...overrides,
  }
  return {
    ctx, state,
    submit: mobileFunction("submitMessage", ctx),
    switchTo(id) {
      ctx.conversationIdRef.current = id
      ctx.conversationViewRef.current++
      ctx.pendingReplyClientIdRef.current = null
      state.typing = false
      state.messages = []
    },
  }
}

const reply = id => ({
  conversation_id: id,
  assistant_message_id: `reply-${id}`,
  reply: `reply from ${id}`,
})

test("a late A response cannot change B even when B finishes first", async () => {
  const a = deferred(), b = deferred(), aStarted = deferred()
  const requests = []
  const view = chatView(async (_path, body) => {
    requests.push(body.conversation_id)
    if (body.conversation_id === "A") aStarted.resolve()
    return body.conversation_id === "A" ? a.promise : b.promise
  })
  const sendA = view.submit({ id: "local-a", text: "A" })
  await aStarted.promise
  view.switchTo("B")
  const sendB = view.submit({ id: "local-b", text: "B" })
  b.resolve(reply("B"))
  await sendB
  a.resolve(reply("A"))
  await sendA

  assert.deepEqual(requests, ["A", "B"])
  assert.equal(view.ctx.conversationIdRef.current, "B")
  assert.deepEqual(view.state.messages.map(item => item.id), ["reply-B"])
  assert.equal(view.state.localWrites.at(-1), "B")
  assert.equal(view.state.localWrites.filter(id => id === "A").length, 1)
  assert.equal(view.state.typing, false)
})

test("a voice transcript captured in A sends to A after B opens", async () => {
  const transcript = deferred(), response = deferred()
  const requests = []
  const view = chatView(async (path, body) => {
    requests.push([path, body.conversation_id])
    return path === "/api/chat" ? response.promise : transcript.promise
  }, {
    FileSystem: { readAsStringAsync: async () => "fixture-audio", EncodingType: { Base64: "base64" } },
    createLocalMessageId: () => "local-voice",
    replyModeOverride: "text",
    setReplyModeOverride() {},
  })
  view.ctx.submitMessage = view.submit
  const sendVoice = mobileFunction("sendRecordedVoice", view.ctx)
  const send = sendVoice("file:///synth.m4a", 1)
  view.switchTo("B")
  transcript.resolve({ transcript: "synthetic transcript", voice: {} })
  response.resolve(reply("A"))
  await send
  assert.deepEqual(requests, [["/api/memory", "A"], ["/api/chat", "A"]])
  assert.equal(view.state.messages.length, 0)
  assert.equal(view.state.typing, false)
})

test("switching A to B to A while hydrating A cannot append the stale payload", async () => {
  const hydrating = deferred(), attachments = deferred()
  const view = chatView(async () => reply("A"), {
    hydrateGeneratedImageAttachments: () => {
      hydrating.resolve()
      return attachments.promise
    },
  })
  const sendA = view.submit({ id: "local-a", text: "A" })
  await hydrating.promise
  view.switchTo("B")
  view.switchTo("A")
  attachments.resolve([])
  await sendA
  assert.equal(view.state.messages.length, 0)
  assert.equal(view.ctx.latestCloudMessageIdRef.current, null)
})

test("silent history refresh reads the open draft, independent of the restore pointer", async () => {
  let requests = [], restores = 0
  const context = {
    conversationIdRef: ref("draft-B"),
    conversationViewRef: ref(2),
    restoreRequestRef: ref(1),
    audioLifecycleMountedRef: ref(true),
    historySyncFocusedRef: ref(true),
    historyLocationModeRef: ref(false),
    pendingReplyClientIdRef: ref(null),
    statusProbeClientIdRef: ref(null),
    latestCloudMessageIdRef: ref(null),
    incomingConversationId: undefined,
    shouldStartNewChat: true,
    targetMessageId: undefined,
    getBestLastConversation: async () => { restores++; return "A" },
    apiJson: async (_path, { query }) => { requests.push(query.conversation_id); return [] },
    restoreHistoryItems: async items => items,
    mergeCloudMessages: (current, received) => [...current, ...received],
    setMessages: apply => assert.equal(apply([]).length, 0),
    APP_USER_ID: "fixture-owner",
    HISTORY_PAGE_SIZE: 60,
  }
  const restore = mobileFunction("restoreConversation", context)
  await restore({ silent: true })
  assert.deepEqual(requests, ["draft-B"])
  assert.equal(restores, 0)
  assert.equal(context.conversationIdRef.current, "draft-B")
})

function restorePointerFixture() {
  const rows = new Map()
  return {
    rows,
    from(table) {
      assert.equal(table, "user_state")
      const filters = []
      let action, payload
      const q = {
        update(value) { action = "update"; payload = value; return q },
        upsert(value, opts) {
          assert.deepEqual(opts, { onConflict: "user_id", ignoreDuplicates: true })
          action = "insert"; payload = value; return q
        },
        eq(key, value) { filters.push(row => row[key] === value); return q },
        or(value) {
          const prefix = "updated_at.is.null,updated_at.lt."
          assert.ok(value.startsWith(prefix))
          filters.push(row => row.updated_at === null || row.updated_at < value.slice(prefix.length))
          return q
        },
        select() { return q },
        async maybeSingle() {
          const row = rows.get(payload.user_id)
          const write = action === "insert" ? !row : row && filters.every(matches => matches(row))
          if (write) rows.set(payload.user_id, { ...row, ...payload })
          return { data: write ? { user_id: payload.user_id } : null, error: null }
        },
      }
      return q
    },
  }
}

test("reverse-order pointer writes preserve the latest user window", async () => {
  const db = restorePointerFixture()
  const userId = "fixture-owner"
  const activity = (conversationId, createdAt) => recordLastConversation(db, {
    userId, conversationId, userMessageCreatedAt: `2026-10-08T08:00:0${createdAt}Z`,
  })

  // Both first writes can see the row missing. A concurrent insert conflict
  // still lets the newer activity advance the pointer.
  await Promise.all([activity("A", 1), activity("B", 2)])
  await activity("A", 1)
  assert.equal(db.rows.get(userId).last_conversation_id, "B")
  assert.equal(db.rows.get(userId).last_conversation, "B")
})

test("background routing uses an existing owner window, never a deleted or foreign pointer", async () => {
  const userId = "fixture-owner"
  const source = readFileSync("api/memory.js", "utf8")
  const start = source.indexOf("async function getLastConversationId(")
  const end = source.indexOf("\nasync function saveProactiveMessage", start)
  const tables = {
    user_state: [{ user_id: userId, last_conversation_id: "selected" }],
    conversations: [
      { user_id: userId, conversation_id: "selected", created_at: "2026-10-07" },
      { user_id: userId, conversation_id: "fallback", created_at: "2026-10-08" },
      { user_id: "other-owner", conversation_id: "other", created_at: "2026-10-09" },
    ],
  }
  const route = vm.runInNewContext(`${source.slice(start, end)}\ngetLastConversationId`, {
    supabase: queryFixture(tables),
  })
  assert.equal(await route(userId), "selected")
  tables.conversations.shift()
  assert.equal(await route(userId), "fallback")
  tables.user_state[0].last_conversation_id = "other"
  assert.equal(await route(userId), "fallback")
})

test("a background replay returns its old A message without touching the user's restore pointer", async () => {
  const source = readFileSync("api/memory.js", "utf8")
  const start = source.indexOf("async function saveProactiveMessage(")
  const end = source.indexOf("\n}", start) + 2
  let replayCount = 0
  const save = vm.runInNewContext(`${source.slice(start, end)}\nsaveProactiveMessage`, {
    commitProactiveContact,
    isUnknownProactiveDelivery,
    sendPersistedProactivePush() { assert.fail("a replay must not send another push") },
    supabase: {
      from() { assert.fail("a committed replay must not touch tables or the restore pointer") },
      async rpc(name, args) {
        ++replayCount
        assert.equal(name, "xiaoc_commit_proactive_contact")
        assert.equal(args.p_user_id, "fixture-owner")
        assert.equal(args.p_work_id, "fixture-task")
        assert.equal(args.p_conversation_id, "A")
        return { data: { status: "already_applied", id: "already-delivered", conversation_id: "A" } }
      },
    },
  })
  const replay = await save({
    user_id: "fixture-owner", conversation_id: "A", task: { id: "fixture-task", type: "plan_follow_up" },
    snapshot: { latest_user_id: null, latest_contact_id: null },
  })
  assert.deepEqual({ ...replay }, { messageId: "already-delivered", conversationId: "A" })
  assert.equal(replayCount, 1)
})

test("fresh-window prompt keeps shared identity and excludes another window's raw conflict and active topic", async () => {
  const legacy = {
    id: "A-assistant", user_id: "fixture-owner", conversation_id: "A", role: "assistant",
    content: "synthetic unresolved dispute in A", created_at: "2026-10-08T08:00:00Z",
    metadata: { activeConversationContext: { items: [{
      topic: "dispute-A", context: "old temporary topic", type: "transient",
      kind: "transient", status: "active", source_message_id: "A-user",
    }] } },
  }
  const history = [
    legacy,
    ...["你好", "今天感觉有点低落", "今天想聊烘焙"].map((content, index) => ({
      id: `new-${index}`, user_id: "fixture-owner", conversation_id: `B${index}`, role: "user",
      content, created_at: "2026-10-08T09:00:00Z",
    })),
  ]
  const useServerFunction = name => {
    const start = serverSource.indexOf(`async function ${name}(`)
    const end = serverSource.indexOf("\n}", start) + 2
    return vm.runInNewContext(`${serverSource.slice(start, end)}\n${name}`, {
      supabase: queryFixture({ messages: history }), normalizeActiveConversationContext,
      normalizeProactiveAttentionCandidates, normalizeAssistantOutput: item => item.content,
      formatUserVoiceForPrompt: content => content,
    })
  }
  const recent = useServerFunction("getRecentMessages")
  const continuity = useServerFunction("getLatestConversationContinuity")
  const shared = { persona: "synthetic companion identity", relationshipContract: "shared relationship", coreMemorySnapshot: "confirmed preference" }
  const render = async id => JSON.stringify(buildCachedPromptMessages({
    ...shared,
    history: await recent("fixture-owner", id),
    dynamicContext: formatActiveConversationContext((await continuity("fixture-owner", id)).activeContext),
  }))
  const oldPrompt = await render("A")
  assert.match(oldPrompt, /synthetic unresolved dispute/)
  assert.match(oldPrompt, /dispute-A/)
  for (const [i, item] of history.slice(1).entries()) {
    const prompt = await render(`B${i}`)
    assert.ok(prompt.includes(item.content))
    assert.match(prompt, /synthetic companion identity.*shared relationship.*confirmed preference/)
    assert.doesNotMatch(prompt, /dispute|old temporary topic/)
  }
})
