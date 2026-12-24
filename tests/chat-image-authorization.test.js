import test from "node:test"
import assert from "node:assert/strict"
import { authorizeChatImage } from "../lib/chatImageAuthorization.js"
import { CHAT_IMAGE_TOOL, generateChatImage, parseChatImageToolCall } from "../lib/chatImageGeneration.js"

function decision(args) {
  return parseChatImageToolCall({
    tool_calls: [{ id: "fixture", function: {
      name: CHAT_IMAGE_TOOL.function.name,
      arguments: JSON.stringify({ mode: "generate", instruction: "A fox in snow", ...args }),
    } }],
  })
}

test("the main chat tool can express natural requests, redraws and contextual confirmation", () => {
  const cases = [
    { text: "雪原狐狸会不会很好看，能画给我看看吗？", quote: "能画给我看看吗？" },
    { text: "就按你说的，换成雪夜再来一张吧", quote: "换成雪夜再来一张吧" },
    { text: "行，就这么来", quote: "行，就这么来", proposal: "要我画一张雪夜狐狸吗？" },
  ]
  for (const { text, quote, proposal } of cases) {
    const parsed = decision({
      intent: proposal ? "confirmation" : "request",
      user_evidence: quote,
      proposal_evidence: proposal,
    })
    assert.equal(authorizeChatImage({
      currentMessage: text, previousAssistant: proposal, decision: parsed, sourceMode: "ordinary",
    })?.mode, "generate")
  }
})

test("no tool decision means no authorization for discussion, capability questions, feedback, ambiguity and refusal", () => {
  for (const currentMessage of [
    "人像的光线要柔和一点才好看", "你有没有画图功能？", "这一张颜色太深了",
    "也许可以吧", "先不要画了", "刚才是想画，现在不想了",
  ]) {
    const parsed = parseChatImageToolCall({ content: "fixture modeling an ordinary text response" })
    assert.equal(authorizeChatImage({ currentMessage, decision: parsed, sourceMode: "ordinary" }), null)
  }
})

test("stale or invented consent, unsupported intent, and missing confirmation context cannot authorize", () => {
  const currentMessage = "好呀"
  const request = decision({ intent: "request", user_evidence: "请画一张" })
  const confirmation = decision({ intent: "confirmation", user_evidence: currentMessage, proposal_evidence: "要我画吗？" })
  for (const [parsed, previousAssistant] of [
    [request, "要我画吗？"], [confirmation, undefined], [confirmation, "我也喜欢狐狸"],
    [decision({ intent: "unclear", user_evidence: currentMessage }), "要我画吗？"],
  ]) {
    assert.equal(authorizeChatImage({ currentMessage, decision: parsed, previousAssistant, sourceMode: "ordinary" }), null)
  }
  assert.equal(authorizeChatImage({
    currentMessage, decision: confirmation, previousAssistant: "要我画吗？", sourceMode: "real_album_source",
  }), null)
})

test("provider rejects forged, missing, wrong-mode or real-album authorization before payment", async () => {
  const currentMessage = "画一只狐狸"
  const authorization = authorizeChatImage({
    decision: decision({ intent: "request", user_evidence: currentMessage }), currentMessage, sourceMode: "ordinary",
  })
  let calls = 0
  const fetchImpl = async () => { calls++; throw new Error("unexpected provider call") }
  for (const args of [{}, { authorization: { mode: "generate" } },
    { authorization, sourceImage: "https://example.invalid/image" },
    { authorization, sourceMode: "real_album_source" }]) {
    await assert.rejects(generateChatImage({ instruction: "fixture", fetchImpl, ...args }))
  }
  assert.equal(calls, 0)
})
