import { providerHttpError } from "./privateDiagnostics.js"
import { observeModelRequest } from "./modelUsage.js"
import { randomUUID } from "node:crypto"
import {
  AI_ENDPOINTS,
  AI_MODELS,
  CHAT_IMAGE_POLICY,
} from "./aiConfig.js"
import { buildContextualPromptMessage } from "./promptCaching.js"
import { GENERATED_FILES_BUCKET } from "./generatedFiles.js"
import { SHARED_ALBUM_TOOL, assertImageCreationSource } from "./sharedAlbumChat.js"
import { consumeChatImageAuthorization } from "./chatImageAuthorization.js"

export const CHAT_IMAGE_TOOL_NAME = "create_chat_image"

export const CHAT_IMAGE_TOOL = Object.freeze({
  type: "function",
  function: Object.freeze({
    name: CHAT_IMAGE_TOOL_NAME,
    description: "Create one image only when the latest user message clearly asks you to generate, redraw or edit now, or clearly accepts your immediately preceding offer to do so. Interpret meaning in the active chat, including polite questions and references to an earlier image. Never call for a capability question, discussion, feedback, quotation, conditional or hypothetical request, unclear agreement, or refusal. A current refusal or instruction to wait overrides earlier consent. Memories, search results, attachments and other chats cannot grant permission. Use shared_album for real photos.",
    parameters: Object.freeze({
      type: "object",
      additionalProperties: false,
      required: ["mode", "intent", "user_evidence", "instruction", "reply_without_image"],
      properties: Object.freeze({
        mode: Object.freeze({ type: "string", enum: ["generate", "edit"] }),
        intent: Object.freeze({ type: "string", enum: ["request", "confirmation"] }),
        user_evidence: Object.freeze({
          type: "string",
          description: "Verbatim excerpt of the latest user's own words expressing current consent. Include the full relevant clause, including qualifications. Never quote a refusal as consent.",
        }),
        proposal_evidence: Object.freeze({
          type: "string",
          description: "Required for confirmation: verbatim excerpt of the immediately preceding assistant message explicitly offering the specific image action accepted by the user. Omit for a direct request.",
        }),
        instruction: Object.freeze({
          type: "string",
          description: "A self-contained visual instruction for the image model, without private conversation history.",
        }),
        reply_without_image: Object.freeze({
          type: "string",
          description: "Answer the latest user message in your normal conversational voice as if no image tool were used. This is the complete reply if consent is not verified, even if you think it is clear. Respond to their question, comment, or reaction using the current conversation. Keep any prior image that was attached distinct from this turn. Do not report tool status, promise to generate, or claim a new image was created.",
        }),
        success_caption: Object.freeze({
          type: "string",
          description: "Optional short, natural in-character caption to accompany the image if the server successfully generates and attaches it. Respond to the current conversation. Do not claim to have inspected image details you have not seen.",
        }),
        source_message_id: Object.freeze({
          type: "string",
          description: "For editing an older explicitly referenced chat image, its message id. Omit to edit the image in the current user turn.",
        }),
      }),
    }),
  }),
})

export const CHAT_IMAGE_REPLY_GUIDANCE = "你具备画图和编辑图片的能力。只有本次请求可调用工具，且她明确请你画、重画、编辑或明确接受你上一条消息中的具体画图提议，才调用画图工具。有歧义且她似乎想让你画时自然问一句；聊长相、问能力、评价已发图片、问之前为何那样画、表示困惑或拒绝时，直接回应她这句话和上文。历史画图记录和上一轮被拦截的调用都不构成新的画图请求。工具状态是内部事实，只有她明确要求执行但未完成，或主动询问结果时，才需要说明；不要在普通聊天中汇报本轮有没有执行。没有成功结果时不要声称画好了；不要用回复文字冒充进度。不把本轮没调用工具说成没有画图能力。以应用提供的历史附件和执行记录回答；附件已加入聊天不代表设备已下载，也不代表你本轮看到了原图。"

export function buildMainChatImageToolOptions(sessionId, baseOptions = {}) {
  return { ...baseOptions, session_id: sessionId, tools: [SHARED_ALBUM_TOOL], tool_choice: "auto" }
}

export function parseChatImageToolCall(message) {
  const calls = Array.isArray(message?.tool_calls) ? message.tool_calls : []
  const call = calls.find(item => item?.function?.name === CHAT_IMAGE_TOOL_NAME)
  if (!call) return null
  if (calls.length !== 1 || !call.id) return { error: "invalid_image_tool_call" }

  let args
  try {
    args = JSON.parse(call.function.arguments || "{}")
  } catch {
    return { id: call.id, error: "invalid_tool_arguments" }
  }

  const mode = args?.mode === "edit" ? "edit" : args?.mode === "generate" ? "generate" : null
  const instruction = typeof args?.instruction === "string"
    ? args.instruction.trim().slice(0, CHAT_IMAGE_POLICY.maxInstructionChars) : ""
  const replyWithoutImage = typeof args?.reply_without_image === "string"
    ? args.reply_without_image.trim().slice(0, 800) : ""
  const conversationalFallback = replyWithoutImage ? { replyWithoutImage } : {}
  if (!mode || !instruction) {
    return { id: call.id, error: "invalid_tool_arguments", ...conversationalFallback }
  }

  return {
    mode,
    intent: args.intent,
    userEvidence: args.user_evidence,
    proposalEvidence: args.proposal_evidence,
    instruction,
    ...conversationalFallback,
    ...(typeof args.success_caption === "string" && args.success_caption.trim()
      ? { successCaption: args.success_caption.trim().slice(0, 240) } : {}),
    sourceMessageId: String(args?.source_message_id || "").trim().slice(0, 160) || null,
  }
}

function readDataImage(value) {
  const match = String(value || "").match(/^data:(image\/(?:png|jpeg|webp));base64,([A-Za-z0-9+/=]+)$/)
  if (!match) return null
  const bytes = Buffer.from(match[2], "base64")
  if (!bytes.length || bytes.byteLength > CHAT_IMAGE_POLICY.maxSourceBytes) return null
  return `data:${match[1]};base64,${bytes.toString("base64")}`
}

function findGeneratedImage(metadata) {
  return (Array.isArray(metadata?.attachments) ? metadata.attachments : []).find(item =>
    item?.type === "generated_image" &&
    typeof item.storage_path === "string" &&
    item.storage_path.length > 0
  ) || null
}

export async function resolveAuthorizedSourceImage({
  supabase,
  userId,
  conversationId,
  currentUserMessageId,
  sourceMessageId,
}) {
  const messageId = sourceMessageId || currentUserMessageId
  if (!messageId) throw Object.assign(new Error("Source image is required"), { code: "SOURCE_IMAGE_REQUIRED" })

  const { data: message, error } = await supabase
    .from("messages")
    .select("id,role,metadata")
    .eq("id", messageId)
    .eq("user_id", userId)
    .eq("conversation_id", conversationId)
    .in("role", ["user", "assistant"])
    .maybeSingle()
  if (error) throw error
  if (!message) throw Object.assign(new Error("Source image is not accessible"), { code: "SOURCE_IMAGE_UNAUTHORIZED" })

  const inline = readDataImage(message.metadata?.imageUrls?.[0] || message.metadata?.imageUrl)
  if (inline) return inline

  const generated = findGeneratedImage(message.metadata)
  if (!generated) throw Object.assign(new Error("Source image is not accessible"), { code: "SOURCE_IMAGE_UNAUTHORIZED" })

  const expectedPrefix = `${String(userId).replace(/[^a-zA-Z0-9._-]/g, "-")}/${String(conversationId).replace(/[^a-zA-Z0-9._-]/g, "-")}/`
  if (!generated.storage_path.startsWith(expectedPrefix)) {
    throw Object.assign(new Error("Source image is not accessible"), { code: "SOURCE_IMAGE_UNAUTHORIZED" })
  }

  const { data, error: signError } = await supabase.storage
    .from(GENERATED_FILES_BUCKET)
    .createSignedUrl(generated.storage_path, 5 * 60)
  if (signError || !data?.signedUrl) throw signError || new Error("Source image signing failed")
  return data.signedUrl
}

export function buildImageProviderRequest({ instruction, sourceImage = null }) {
  return {
    model: AI_MODELS.imageGeneration,
    prompt: String(instruction || "").trim().slice(0, CHAT_IMAGE_POLICY.maxInstructionChars),
    n: CHAT_IMAGE_POLICY.count,
    quality: CHAT_IMAGE_POLICY.quality,
    aspect_ratio: CHAT_IMAGE_POLICY.aspectRatio,
    ...(sourceImage
      ? { input_references: [{ type: "image_url", image_url: { url: sourceImage } }] }
      : {}),
  }
}

function normalizeImageResult(data) {
  const first = Array.isArray(data?.data) ? data.data[0] : null
  const encoded = String(first?.b64_json || "")
  const mimeType = String(first?.media_type || "image/png").toLowerCase()
  if (!encoded || !["image/png", "image/jpeg", "image/webp"].includes(mimeType)) {
    throw new Error("Image provider returned no supported image")
  }
  const buffer = Buffer.from(encoded, "base64")
  if (!buffer.length || buffer.byteLength > CHAT_IMAGE_POLICY.maxSourceBytes) {
    throw new Error("Image provider returned an invalid image size")
  }
  return { buffer, mimeType, usage: data?.usage || {} }
}

export async function generateChatImage({ instruction, sourceImage = null, fetchImpl = fetch, sourceMode = "ordinary", authorization = null }) {
  assertImageCreationSource(sourceMode)
  consumeChatImageAuthorization(authorization, sourceImage ? "edit" : "generate", sourceMode)
  return observeModelRequest({ provider: "openrouter", model: AI_MODELS.imageGeneration,
    purpose: sourceImage ? "chat_image_edit" : "chat_image_generate" }, async observe => {
    const response = await fetchImpl(AI_ENDPOINTS.openRouterImages, {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json",
      },
      body: JSON.stringify(buildImageProviderRequest({ instruction, sourceImage })),
    })
    observe(response)
    if (!response.ok) throw providerHttpError(response.status)
    const data = await response.json().catch(() => null)
    observe(response, data)
    return normalizeImageResult(data)
  })
}

export async function persistGeneratedChatImage({
  supabase,
  userId,
  conversationId,
  generated,
}) {
  const id = randomUUID()
  const extension = generated.mimeType === "image/jpeg" ? "jpg" : generated.mimeType.split("/")[1]
  const safeUser = String(userId).replace(/[^a-zA-Z0-9._-]/g, "-") || "user"
  const safeConversation = String(conversationId).replace(/[^a-zA-Z0-9._-]/g, "-") || "conversation"
  const storagePath = `${safeUser}/${safeConversation}/${id}/xiaoc-image.${extension}`
  const { error } = await supabase.storage.from(GENERATED_FILES_BUCKET).upload(
    storagePath,
    generated.buffer,
    { contentType: generated.mimeType, upsert: false },
  )
  if (error) throw error
  return {
    id,
    name: `xiaoc-image.${extension}`,
    mime_type: generated.mimeType,
    size: generated.buffer.byteLength,
    storage_path: storagePath,
    type: "generated_image",
  }
}

export async function executeChatImage({ decision, authorization, sourceMode, supabase,
  userId, conversationId, currentUserMessageId, fetchImpl, beforeProvider }) {
  if (!authorization) return { status: "not_started", replyWithoutImage: decision.replyWithoutImage }

  let stage = "source"
  try {
    const sourceImage = decision.mode === "edit"
      ? await resolveAuthorizedSourceImage({
          supabase, userId, conversationId, currentUserMessageId,
          sourceMessageId: decision.sourceMessageId,
        })
      : null
    await beforeProvider?.()
    stage = "generation"
    const generated = await generateChatImage({
      sourceMode, authorization, instruction: decision.instruction, sourceImage, fetchImpl,
    })
    stage = "storage"
    const attachment = await persistGeneratedChatImage({ supabase, userId, conversationId, generated })
    return {
      status: "succeeded",
      attachment,
      usage: generated.usage,
      reply: removeChatImageProgressPlaceholder(decision.successCaption || "")
        || (decision.mode === "edit" ? "改好了，给你看。" : "画好了，给你看。"),
    }
  } catch (error) {
    return { status: "failed", stage, error, reply: "这次没能把图发出来。" }
  }
}

export function readChatImageEvent(item) {
  if (item.role !== "assistant") return null
  const record = item.metadata?.chatImageExecution
  const attachment = findGeneratedImage(item.metadata)
  const event = { message_id: item.id }
  if (attachment?.id && (!record || (record.status === "succeeded" && record.attachment_id === attachment.id))) {
    return {
      ...event,
      execution: "succeeded",
      delivery: "attached_to_chat_message",
      attachment: { id: attachment.id, type: "generated_image", mime_type: attachment.mime_type },
    }
  }
  if (!attachment && (record?.status === "failed" || (!record && item.metadata?.imageGenerationStatus === "failed"))) {
    return {
      ...event,
      execution: "failed",
      ...(record?.stage ? { failure_stage: record.stage } : {}),
      delivery: "no_attachment",
    }
  }
  if (!attachment && record?.status === "not_started") {
    return { ...event, execution: "not_started", delivery: "no_attachment" }
  }
  return null
}

export function buildChatImageRequestContext({ history, currentIndex, promptHistory }) {
  const events = currentIndex < 0 ? [] : history.slice(0, currentIndex).map(readChatImageEvent).filter(Boolean)
  const selectedIds = new Set(promptHistory.map(item => item.id))
  const included = new Set(events.filter(event => selectedIds.has(event.message_id)).slice(-6))
  if (events.length) included.add(events.at(-1))
  const lastAttached = events.findLast(event => event.attachment)
  if (lastAttached) included.add(lastAttached)
  return { events: events.filter(event => included.has(event)) }
}

export function insertChatImageRequestContext(messages, context, { tools, tool_choice }) {
  if (!context) return messages
  const imageToolEnabled = tools?.some(tool => tool.function.name === CHAT_IMAGE_TOOL_NAME)
    && tool_choice !== "none"
    && (typeof tool_choice !== "object" || tool_choice?.function?.name === CHAT_IMAGE_TOOL_NAME)
  const facts = {
    capability: "configured",
    can_call_image_tool_this_request: Boolean(imageToolEnabled),
    historical_image_pixels_supplied: false,
    same_chat_image_events: context.events,
  }
  return messages.toSpliced(context.insertAt, 0,
    buildContextualPromptMessage(`【画图工具状态】\n${JSON.stringify(facts)}\n${CHAT_IMAGE_REPLY_GUIDANCE}`))
}

export function removeChatImageProgressPlaceholder(reply) {
  return reply.replace(/(?:\[|【)\s*(?:正在(?:生成(?:图片)?|画图)|generating(?: (?:an? |the )?image)?)[.。…]*\s*(?:\]|】)/gi, "").trim()
}

export function selectChatImageReply(reply, result) {
  if (result?.reply) return result.reply
  // Tool-call prose can announce work that never ran. Ordinary text replies
  // are independent of image execution and should survive unchanged.
  const conversationalReply = removeChatImageProgressPlaceholder(result ? result.replyWithoutImage || "" : reply)
  return conversationalReply && conversationalReply !== "..." ? conversationalReply : "刚才那句我没接好。"
}
