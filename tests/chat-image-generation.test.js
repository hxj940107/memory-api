import { observeModelRequest } from "../lib/modelUsage.js"
import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { buildClaudeRequest } from "../lib/claudeRequest.js"
import { buildCachedPromptMessages } from "../lib/promptCaching.js"

import {
  CHAT_IMAGE_TOOL,
  buildChatImageRequestContext,
  buildImageProviderRequest,
  buildMainChatImageToolOptions,
  executeChatImage,
  insertChatImageRequestContext,
  readChatImageEvent,
  generateChatImage,
  parseChatImageToolCall,
  persistGeneratedChatImage,
  resolveAuthorizedSourceImage,
  removeChatImageProgressPlaceholder,
  selectChatImageReply,
} from "../lib/chatImageGeneration.js"
import { AI_ENDPOINTS, AI_MODELS, CHAT_IMAGE_POLICY } from "../lib/aiConfig.js"
import { authorizeChatImage } from "../lib/chatImageAuthorization.js"

const toolMessage = (args) => ({
  tool_calls: [{
    id: "tool-1",
    type: "function",
    function: { name: "create_chat_image", arguments: JSON.stringify(args) },
  }],
})

test("ordinary assistant replies do not request image generation", () => {
  assert.equal(parseChatImageToolCall({ content: "Just a normal reply." }), null)
  assert.equal(CHAT_IMAGE_TOOL.function.name, "create_chat_image")
})

function fixtureAuthorization(currentMessage, mode = "generate") {
  return authorizeChatImage({
    decision: { mode, intent: "request", userEvidence: currentMessage },
    currentMessage, sourceMode: "ordinary",
  })
}

test("Claude image tool parses a single decision; duplicate or mixed calls cannot execute", () => {
  const raw = toolMessage({
    mode: "generate", intent: "request", user_evidence: "Draw a lighthouse",
    instruction: "A small lighthouse on a foggy coast", success_caption: "灯是给你留的。",
  })
  assert.deepEqual(parseChatImageToolCall(raw), {
    mode: "generate", intent: "request", userEvidence: "Draw a lighthouse", proposalEvidence: undefined,
    instruction: "A small lighthouse on a foggy coast", successCaption: "灯是给你留的。", sourceMessageId: null,
  })
  const [call] = raw.tool_calls
  for (const extra of [call, { id: "album", function: { name: "shared_album" } }]) {
    assert.equal(parseChatImageToolCall({ tool_calls: [call, extra] }).error, "invalid_image_tool_call")
  }
})

test("image provider configuration is centralized and always requests one image", () => {
  const request = buildImageProviderRequest({
    instruction: "A small lighthouse on a foggy coast",
  })
  assert.equal(AI_ENDPOINTS.openRouterImages, "https://openrouter.ai/api/v1/images")
  assert.equal(AI_MODELS.imageGeneration, "openai/gpt-image-2.5-flare")
  assert.equal(request.model, AI_MODELS.imageGeneration)
  assert.equal(request.n, 1)
  assert.equal(request.quality, CHAT_IMAGE_POLICY.quality)
  assert.equal(request.aspect_ratio, CHAT_IMAGE_POLICY.aspectRatio)
  assert.equal("input_references" in request, false)

  const edit = buildImageProviderRequest({
    instruction: "Turn this into a watercolor",
    sourceImage: "data:image/png;base64,aGVsbG8=",
  })
  assert.equal(edit.input_references.length, 1)
})

test("successful provider output is decoded once and persisted without base64 metadata", async () => {
  let providerCalls = 0
  const generated = await generateChatImage({
    authorization: fixtureAuthorization("Draw a fictional lighthouse"),
    instruction: "A small lighthouse on a foggy coast",
    fetchImpl: async (url, options) => {
      providerCalls += 1
      assert.equal(url, AI_ENDPOINTS.openRouterImages)
      assert.equal(JSON.parse(options.body).n, 1)
      return {
        ok: true,
        async json() {
          return {
            data: [{ b64_json: Buffer.from("fictional image").toString("base64"), media_type: "image/png" }],
            usage: { total_tokens: 12, cost: 0.01 },
          }
        },
      }
    },
  })
  assert.equal(providerCalls, 1)

  const uploads = []
  const attachment = await persistGeneratedChatImage({
    supabase: {
      storage: { from: () => ({ upload: async (...args) => (uploads.push(args), { error: null }) }) },
    },
    userId: "user",
    conversationId: "fictional-conversation",
    generated,
  })
  assert.equal(attachment.type, "generated_image")
  assert.equal(attachment.mime_type, "image/png")
  assert.equal("b64_json" in attachment, false)
  assert.equal("url" in attachment, false)
  assert.equal(uploads.length, 1)
})

test("provider failures are not retried", async () => {
  let calls = 0
  await assert.rejects(generateChatImage({
    authorization: fixtureAuthorization("Draw a fictional landscape"),
    instruction: "A fictional landscape",
    fetchImpl: async () => {
      calls += 1
      return { ok: false, status: 502, json: async () => ({ error: { message: "failed" } }) }
    },
  }), { code: "provider_http_error", status: 502, message: "Provider request rejected" })
  assert.equal(calls, 1)
})

function messageQuery(result) {
  return {
    select() { return this },
    eq() { return this },
    in() { return this },
    async maybeSingle() { return result },
  }
}

test("editing accepts only an authorized image from the same user and conversation", async () => {
  const image = await resolveAuthorizedSourceImage({
    supabase: {
      from: () => messageQuery({
        data: {
          id: "fictional-message",
          role: "user",
          metadata: { imageUrl: "data:image/png;base64,aGVsbG8=" },
        },
        error: null,
      }),
    },
    userId: "user",
    conversationId: "fictional-conversation",
    currentUserMessageId: "fictional-message",
  })
  assert.equal(image, "data:image/png;base64,aGVsbG8=")
})

test("invalid or inaccessible edit sources fail closed before provider use", async () => {
  await assert.rejects(resolveAuthorizedSourceImage({
    supabase: { from: () => messageQuery({ data: null, error: null }) },
    userId: "user",
    conversationId: "fictional-conversation",
    currentUserMessageId: "missing-message",
  }), error => error.code === "SOURCE_IMAGE_UNAUTHORIZED")

  await assert.rejects(resolveAuthorizedSourceImage({
    supabase: {
      from: () => messageQuery({
        data: { id: "message", role: "user", metadata: { imageUrl: "https://untrusted.example/image.png" } },
        error: null,
      }),
    },
    userId: "user",
    conversationId: "fictional-conversation",
    currentUserMessageId: "message",
  }), error => error.code === "SOURCE_IMAGE_UNAUTHORIZED")
})

test("persisted generated images can be authorized as later edit sources", async () => {
  const signedCalls = []
  const result = await resolveAuthorizedSourceImage({
    supabase: {
      from: () => messageQuery({
        data: {
          id: "assistant-message",
          role: "assistant",
          metadata: {
            attachments: [{
              type: "generated_image",
              storage_path: "user/fictional-conversation/image/xiaoc-image.png",
            }],
          },
        },
        error: null,
      }),
      storage: {
        from: () => ({
          async createSignedUrl(path, expiresIn) {
            signedCalls.push({ path, expiresIn })
            return { data: { signedUrl: "https://signed.example/image" }, error: null }
          },
        }),
      },
    },
    userId: "user",
    conversationId: "fictional-conversation",
    currentUserMessageId: "current-message",
    sourceMessageId: "assistant-message",
  })
  assert.equal(result, "https://signed.example/image")
  assert.equal(signedCalls.length, 1)
})

test("main chat tool definition is stable and keepalive does not receive it", () => {
  const first = buildMainChatImageToolOptions("conversation-1")
  const second = buildMainChatImageToolOptions("conversation-1")
  assert.deepEqual(first, second)

  const chat = fs.readFileSync(new URL("../api/chat.js", import.meta.url), "utf8")
  const keepaliveStart = chat.indexOf("req.body?.action === BP1_CACHE_KEEPALIVE_TASK_TYPE")
  const keepaliveEnd = chat.indexOf(`if (req.identity?.actorType !== "authenticated_user"`, keepaliveStart)
  assert.doesNotMatch(chat.slice(keepaliveStart, keepaliveEnd), /buildMainChatImageToolOptions|generateChatImage/)
  assert.match(chat, /p_metadata: \{[\s\S]*attachments\.length \? \{ attachments \}/)
  assert.match(chat, /tool_choice: "none"/)
})

test("mobile renders persisted generated images through the existing chat image component", () => {
  const app = fs.readFileSync(new URL("../mobile/XiaoC/src/app/chat.tsx", import.meta.url), "utf8")
  const history = fs.readFileSync(new URL("../api/history.js", import.meta.url), "utf8")
  assert.match(app, /hydrateGeneratedImageAttachments/)
  assert.match(app, /isImageAttachment\(attachment\)/)
  assert.match(app, /<ChatMessageImage/)
  assert.match(history, /metadata: privateHistoryMetadata\(item\.metadata\)/)
})

test("execution reports success only with an uploaded attachment and preserves it as historical evidence", async () => {
  let uploads = 0
  let requests = 0
  const upload = async () => { uploads += 1; return { error: null } }
  const authorization = fixtureAuthorization("画一只狐狸")
  const args = {
    decision: { mode: "generate", instruction: "A fox in snow", successCaption: "这只狐狸就送给你啦。" },
    sourceMode: "ordinary",
    supabase: { storage: { from: () => ({ upload }) } },
    userId: "user", conversationId: "fixture",
    fetchImpl: async () => {
      requests += 1
      return { ok: true, json: async () => ({ data: [{ b64_json: "aGVsbG8=" }] }) }
    },
  }
  const blocked = await executeChatImage(args)
  assert.equal(blocked.status, "not_started")
  assert.equal(blocked.reply, undefined)
  assert.equal(selectChatImageReply("给你发了这只狐狸。", blocked), "刚才那句我没接好。")
  const result = await executeChatImage({ ...args, authorization })
  assert.equal(result.status, "succeeded")
  assert.equal(selectChatImageReply("...", result), "这只狐狸就送给你啦。")
  assert.equal(result.attachment.type, "generated_image")
  assert.deepEqual(readChatImageEvent({
    role: "assistant", id: "prior", metadata: { attachments: [result.attachment] },
  }), {
    message_id: "prior", execution: "succeeded", delivery: "attached_to_chat_message",
    attachment: { id: result.attachment.id, type: "generated_image", mime_type: "image/png" },
  })

  assert.equal((await executeChatImage({ ...args, authorization })).status, "failed")
  assert.equal(requests, 1)
  assert.equal(uploads, 1)
})

test("provider and upload failure deliver no attachment or success text", async () => {
  const providerSuccess = { ok: true, json: async () => ({ data: [{ b64_json: "aGVsbG8=" }] }) }
  for (const response of [providerSuccess, { ok: false, status: 502, json: async () => ({}) }]) {
    const result = await executeChatImage({
      decision: { mode: "generate", instruction: "A fox in snow", successCaption: "这只狐狸就送给你啦。" },
      sourceMode: "ordinary", authorization: fixtureAuthorization("画一只狐狸"),
      supabase: { storage: { from: () => ({ upload: async () => ({ error: new Error("upload error") }) }) } },
      userId: "user", conversationId: "fixture",
      fetchImpl: async () => response,
    })
    assert.equal(result.status, "failed")
    assert.equal(result.attachment, undefined)
    assert.equal(selectChatImageReply("图来了。", result), "这次没能把图发出来。")
  }
  assert.equal(readChatImageEvent({ role: "assistant", metadata: { imageGenerationStatus: "failed" } }).delivery, "no_attachment")
  assert.equal(readChatImageEvent({ role: "assistant", content: "图发了", metadata: {} }), null)
  assert.equal(removeChatImageProgressPlaceholder("[正在生成]"), "")
  assert.equal(removeChatImageProgressPlaceholder("我在。"), "我在。")
})

test("the next Claude request carries committed image facts even when tool use and recent text are absent", async () => {
  const attachment = { id: "image-1", type: "generated_image", mime_type: "image/png", storage_path: "private/path" }
  const history = [
    { id: "sent", role: "assistant", content: "reply", metadata: { attachments: [attachment],
      chatImageExecution: { status: "succeeded", attachment_id: "image-1" } } },
    { id: "failed", role: "assistant", content: "reply", metadata: {
      chatImageExecution: { status: "failed", stage: "storage" },
    } },
    { id: "fake", role: "assistant", content: "[正在生成] 我已经画好了。", metadata: {} },
    { id: "incomplete", role: "assistant", metadata: { chatImageExecution: { status: "succeeded" } } },
    { id: "current", role: "user", content: "刚才那张呢？" },
    { id: "future", role: "assistant", metadata: { attachments: [attachment] } },
  ]
  const promptHistory = history.slice(1, 3)
  const messages = buildCachedPromptMessages({ persona: "fixture", history: promptHistory })
  const insertAt = messages.length
  messages.push({ role: "user", content: history[4].content })
  const chatImageContext = { insertAt, ...buildChatImageRequestContext({ history, currentIndex: 4, promptHistory }) }

  const chat = fs.readFileSync(new URL("../api/chat.js", import.meta.url), "utf8")
  const start = chat.indexOf("async function callLLM(")
  const end = chat.indexOf("\n}", start) + 2
  let body
  const callLLM = vm.runInNewContext(`(${chat.slice(start, end)})`, {
    AI_ENDPOINTS, AI_MODELS, buildClaudeRequest, insertChatImageRequestContext, observeModelRequest, process: { env: {} },
    normalizeAssistantOutput: message => message?.content,
    fetch: async (_url, request) => {
      body = JSON.parse(request.body)
      return { ok: true, json: async () => ({ choices: [{ message: { content: "fixture" } }] }) }
    },
  })
  for (const [tools, tool_choice, enabled] of [
    [[CHAT_IMAGE_TOOL], "auto", true],
    [[CHAT_IMAGE_TOOL], "none", false],
    [[], "auto", false],
    [[CHAT_IMAGE_TOOL], { type: "function", function: { name: "shared_album" } }, false],
  ]) {
    await callLLM(messages, AI_MODELS.chat, { chatImageContext, tools, tool_choice })
    assert.equal(body.chatImageContext, undefined)
    const context = body.messages[insertAt].content
    const facts = JSON.parse(context.split("\n").find(line => line.startsWith('{"capability"')))
    assert.equal(facts.capability, "configured")
    assert.equal(facts.historical_image_pixels_supplied, false)
    assert.equal(facts.can_call_image_tool_this_request, enabled)
    assert.deepEqual(facts.same_chat_image_events, [
      { message_id: "sent", execution: "succeeded", delivery: "attached_to_chat_message",
        attachment: { id: "image-1", type: "generated_image", mime_type: "image/png" } },
      { message_id: "failed", execution: "failed", failure_stage: "storage", delivery: "no_attachment" },
    ])
    assert.doesNotMatch(JSON.stringify(body), /image_url|private\/path|display_url/)
    assert.equal(body.messages[insertAt + 1].content, "刚才那张呢？")
  }
})


test("ordinary image discussion keeps visible chat text and does not report internal execution status", () => {
  const commentReply = "可能是表情太认真了，你觉得哪儿最显成熟？"
  assert.equal(selectChatImageReply(commentReply), commentReply)
  assert.equal(selectChatImageReply("我也觉得。\n[正在生成]"), "我也觉得。")
  assert.equal(selectChatImageReply("[正在生成]"), "刚才那句我没接好。")
  const askResultReply = "刚才那张已经附在上一条消息里了。"
  assert.equal(selectChatImageReply(askResultReply), askResultReply)
})


test("two rejected image calls use the same completion's conversational answer and never call the image provider", async () => {
  const turns = [
    { text: "你怎么把自己画这么成熟", reply: "可能我把自己想得太严肃了，你说得还真有点准。" },
    { text: "哈？", reply: "我是说我把那张画的神情想得太认真了，跟年龄倒没什么关系。" },
  ]
  assert.ok(CHAT_IMAGE_TOOL.function.parameters.required.includes("reply_without_image"))
  for (const { text, reply } of turns) {
    const decision = parseChatImageToolCall(toolMessage({
      mode: "generate",
      intent: "confirmation",
      user_evidence: text,
      proposal_evidence: "我能重新画一张。",
      instruction: "Fictional portrait",
      success_caption: "给你画了个年轻点的版本。",
      reply_without_image: reply,
    }))
    const authorization = authorizeChatImage({
      decision,
      currentMessage: text,
      previousAssistant: "刚才那张画太严肃了。",
      sourceMode: "ordinary",
    })
    const result = await executeChatImage({
      decision, authorization, sourceMode: "ordinary",
      fetchImpl: () => assert.fail("rejected image request reached the provider"),
    })
    assert.equal(result.status, "not_started")
    assert.equal(result.attachment, undefined)
    assert.equal(selectChatImageReply("画好啦。", result), reply)
  }
})

test("incomplete image arguments can still carry a standalone conversational reply", async () => {
  const reply = "我应该把表情画得放松一点。"
  const decision = parseChatImageToolCall(toolMessage({ reply_without_image: reply }))
  assert.equal(decision.error, "invalid_tool_arguments")
  assert.equal(selectChatImageReply("...", await executeChatImage({ decision, authorization: null })), reply)
})
