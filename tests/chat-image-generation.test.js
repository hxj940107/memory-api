import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"

import {
  CHAT_IMAGE_TOOL,
  buildImageProviderRequest,
  buildMainChatImageToolOptions,
  executeChatImage,
  formatChatImageHistory,
  generateChatImage,
  parseChatImageToolCall,
  persistGeneratedChatImage,
  resolveAuthorizedSourceImage,
  removeChatImageProgressPlaceholder,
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
    instruction: "A small lighthouse on a foggy coast",
  })
  assert.deepEqual(parseChatImageToolCall(raw), {
    mode: "generate", intent: "request", userEvidence: "Draw a lighthouse", proposalEvidence: undefined,
    instruction: "A small lighthouse on a foggy coast", sourceMessageId: null,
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
  }), /failed/)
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
  const keepaliveEnd = chat.indexOf("const existingClientTurn", keepaliveStart)
  assert.doesNotMatch(chat.slice(keepaliveStart, keepaliveEnd), /buildMainChatImageToolOptions|generateChatImage/)
  assert.match(chat, /metadata: \{[\s\S]*attachments\.length \? \{ attachments \}/)
  assert.match(chat, /tool_choice: "none"/)
})

test("mobile renders persisted generated images through the existing chat image component", () => {
  const app = fs.readFileSync(new URL("../mobile/XiaoC/src/app/chat.tsx", import.meta.url), "utf8")
  const history = fs.readFileSync(new URL("../api/history.js", import.meta.url), "utf8")
  assert.match(app, /hydrateGeneratedImageAttachments/)
  assert.match(app, /isImageAttachment\(attachment\)/)
  assert.match(app, /<ChatMessageImage/)
  assert.match(history, /metadata: item\.metadata \|\| \{\}/)
})

test("execution reports success only with an uploaded attachment and preserves it as historical evidence", async () => {
  let uploads = 0
  let requests = 0
  const upload = async () => { uploads += 1; return { error: null } }
  const authorization = fixtureAuthorization("画一只狐狸")
  const args = {
    decision: { mode: "generate", instruction: "A fox in snow" },
    sourceMode: "ordinary",
    supabase: { storage: { from: () => ({ upload }) } },
    userId: "user", conversationId: "fixture",
    fetchImpl: async () => {
      requests += 1
      return { ok: true, json: async () => ({ data: [{ b64_json: "aGVsbG8=" }] }) }
    },
  }
  assert.equal((await executeChatImage(args)).status, "not_started")
  const result = await executeChatImage({ ...args, authorization })
  assert.equal(result.status, "succeeded")
  assert.equal(result.attachment.type, "generated_image")
  assert.match(formatChatImageHistory({
    role: "assistant", id: "prior", metadata: { attachments: [result.attachment] },
  }), /已随这条消息发送图片附件.*prior/)

  assert.equal((await executeChatImage({ ...args, authorization })).status, "failed")
  assert.equal(requests, 1)
  assert.equal(uploads, 1)
})

test("provider and upload failure deliver no attachment or success text", async () => {
  const providerSuccess = { ok: true, json: async () => ({ data: [{ b64_json: "aGVsbG8=" }] }) }
  for (const response of [providerSuccess, { ok: false, status: 502, json: async () => ({}) }]) {
    const result = await executeChatImage({
      decision: { mode: "generate", instruction: "A fox in snow" },
      sourceMode: "ordinary", authorization: fixtureAuthorization("画一只狐狸"),
      supabase: { storage: { from: () => ({ upload: async () => ({ error: new Error("upload error") }) }) } },
      userId: "user", conversationId: "fixture",
      fetchImpl: async () => response,
    })
    assert.equal(result.status, "failed")
    assert.equal(result.attachment, undefined)
    assert.match(result.reply, /没能/)
  }
  assert.match(formatChatImageHistory({ role: "assistant", metadata: { imageGenerationStatus: "failed" } }), /没有发出/)
  assert.equal(formatChatImageHistory({ role: "assistant", content: "图发了", metadata: {} }), "")
  assert.equal(removeChatImageProgressPlaceholder("[正在生成]"), "")
  assert.equal(removeChatImageProgressPlaceholder("我在。"), "我在。")
})
