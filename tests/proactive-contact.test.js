import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { buildProactiveAttentionPrompt } from "../lib/proactiveAttentionSend.js"
import { formatProactiveContactHistory, readLatestProactiveContact } from "../lib/proactiveContact.js"

const contact = { role: "assistant", created_at: "2026-12-30T10:00:00Z", source: "inactivity_reach_out",
  intent: "想靠近她", content: "我有点想你了。", response: "other_window" }

test("cooldown reads only owner-scoped proactive rows and excludes the current task before limiting", async () => {
  const calls = []
  const q = { async maybeSingle() { return { data: { id: "contact" } } } }
  for (const method of ["select", "eq", "contains", "gte", "or", "order", "limit"]) {
    q[method] = (...args) => { calls.push([method, ...args]); return q }
  }
  const result = await readLatestProactiveContact({ from: table => { assert.equal(table, "messages"); return q } },
    "owner", { since: contact.created_at, excludeTaskId: 17 })
  assert.equal(result.id, "contact")
  assert.deepEqual(calls, [
    ["select", "id,created_at"], ["eq", "user_id", "owner"], ["eq", "role", "assistant"],
    ["contains", "metadata", { proactive: true }], ["gte", "created_at", contact.created_at],
    ["or", "metadata->>proactiveTaskId.is.null,metadata->>proactiveTaskId.neq.17"],
    ["order", "created_at", { ascending: false }], ["order", "id", { ascending: false }], ["limit", 1],
  ])
})

test("contact formatting preserves observed response state and keeps historical relays out of generation", () => {
  assert.equal(formatProactiveContactHistory({ contacts: [] }), "")
  const snapshot = { latest_user_id: "private-id", contacts: [
    { ...contact, response: "no_later_user_message", crossWindowHistoryDerived: true, content: "DERIVED_SECRET", intent: "DERIVED_MOTIVE" },
    contact,
    ...Array(6).fill({ ...contact, content: "字".repeat(2500), intent: "字".repeat(2500) }),
  ] }
  const prompt = formatProactiveContactHistory(snapshot)
  assert.match(prompt, /连续1次联系后未见她发消息/)
  assert.match(prompt, /她后来在其他窗口发过消息｜当时动机：想靠近她｜我发过：我有点想你了。/)
  assert.doesNotMatch(prompt, /DERIVED|private-id/)
  assert.ok(prompt.length <= 720)
})

test("each live generation path receives the same cross-source context in its existing completion", async () => {
  const source = readFileSync("api/memory.js", "utf8")
  const captured = []
  const fixtures = {
    fetchPinnedMemoryText: async () => "", parseMomentImage: () => ({}), trimText: text => text || "",
    cleanProactiveMessage: text => text, isBadProactiveMessage: () => false, systemPrompt: "synthetic persona",
    formatProactiveContactHistory, loadProactiveFallbackReply: async () => "", AI_MODELS: { chat: "fixture" },
    formatWeatherShadowRecentContext: () => "", WEATHER_SHADOW_POLICY: { location: { city: "fixture" } },
    parseWeatherMessageDecision: value => value,
    buildProactiveAttentionPrompt, getMomentLocalTime: () => ({ date: "2026-12-30", hour: 18, minute: 0 }),
    callSmallLLM: async (messages, options) => { captured.push({ messages, options }); return "我也想来陪陪你。" },
  }
  const contactHistory = { contacts: [contact] }
  for (const [name, args] of [
    ["generateMomentPrivateFollowUpMessage", [{ user_id: "owner", moment: { text: "一条合成动态" }, reason: "fixture", contactHistory }]],
    ["generatePlanFollowUpMessage", [{ user_id: "owner", task: {}, contactHistory }]],
    ["generateWeatherLiveMessage", [{ payload: {}, signal: {}, rhythm: {}, contactHistory }]],
    ["generateProactiveAttentionMessage", [{ recent_messages: [], description: "合成事件" }, contact.created_at, contactHistory]],
  ]) {
    const start = source.indexOf(`async function ${name}(`)
    const end = source.indexOf("\n}", start) + 2
    const generate = vm.runInNewContext(`${source.slice(start, end)}\n${name}`, fixtures)
    await generate(...args)
  }
  assert.deepEqual(captured.map(a => a.options.requestPurpose), [
    "moment_private_follow_up_generation", "plan_follow_up_generation", "weather_limited_send_generation", "proactive_event_generation",
  ])
  assert.deepEqual(captured.map(a => a.options.max_tokens), [90, 80, 120, 90])
  for (const { messages } of captured) {
    const user = messages.find(item => item.role === "user").content
    assert.match(typeof user === "string" ? user : user[0].text, /我发过：我有点想你了。/)
  }
})
