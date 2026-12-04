import { isMomentSourceGrounded, isMomentImageGrounded } from "../lib/momentNarration.js"
import { isAlbumTopicRelevant } from "../lib/sharedAlbumIntent.js"
import { buildAlbumVisionMessage } from "../lib/sharedAlbumVision.js"
import { MOMENT_ALBUM_SCAN_LIMIT, selectMomentAlbumAssets } from "../lib/momentAlbumSelection.js"
import { createClient } from "@supabase/supabase-js"
import { buildClaudeRequest } from "../lib/claudeRequest.js"
import { waitUntil } from "@vercel/functions"
import {
  authenticatedSelfCallHeaders,
} from "../lib/privateAppAuth.js"
import { requireRequestIdentity } from "../lib/requestIdentity.js"
import { loadRecentDeviceActivity, formatDeviceActivityContext } from "../lib/deviceActivityContext.js"
import {
  isInvalidMomentText,
  isMomentTechnicalDiscussion,
  isMomentWritingRequest,
  parseMomentCandidate,
  getMomentCandidateAdmission,
} from "../lib/momentPublishing.js"
import {
  buildMomentSourceMaterials,
  resolveMomentSourceMaterial,
} from "../lib/momentSourceMaterials.js"
import {
  MOMENT_MATERIAL_FETCH_LIMIT,
  MOMENT_MATERIAL_RETENTION_HOURS,
  assignMomentMaterialAliases,
  formatMomentMaterialsForPrompt,
  getMessageNarrativePermission,
  getAlbumNarrativePermission,
  buildAlbumMomentMaterials,
  selectRetainedMomentMaterials,
} from "../lib/momentMaterials.js"
import fs from "fs"
import path from "path"
import {
  AI_ENDPOINTS,
  AI_MODELS,
  APP_USER,
  CACHE_POLICY,
  CONTEXT_BUDGET,
  DEFAULT_INACTIVITY_REACH_OUT_MODE,
  SUMMARY_POLICY,
  WEB_SEARCH_POLICY,
  getInactivityReachOutDelayMinutes,
  normalizeChatModel,
  normalizeCacheText,
  normalizeInactivityReachOutMode,
  isXiaoCMemorySemanticRetrievalEnabled,
  evaluateMemoryJudgePrecheck,
  trimList,
  trimText
} from "../lib/aiConfig.js"
import {
  buildImageDescriptionPrompt,
  buildImageUnderstandingContext,
  normalizeImageKinds,
} from "../lib/imageUnderstanding.js"
import {
  isMemoryJudgeValidationRejectionReason,
  judgeMemory,
} from "../lib/memoryJudge.js"
import { normalizeAssistantOutput } from "../lib/assistantOutput.js"
import { formatUserVoiceForPrompt, normalizeUserVoiceAsset } from "../lib/userVoice.js"
import { runXiaoCMemoryShadowRead } from "../lib/xiaocMemoryShadowRead.js"
import { runXiaoCMemoryNativeCapture } from "../lib/xiaocMemoryNativeCapture.js"
import { writeXiaoCMemoryCaptureStageAudit } from "../lib/xiaocMemoryObservationAudit.js"
import { createXiaoCMemoryEmbeddingProvider } from "../lib/xiaocMemoryEmbedding.js"
import {
  assertOmbreAuthority,
  getMemoryAuthorityMode,
  isOwnedAuthoritativeMode,
  isOwnedFreshEmptyMode,
  MEMORY_AUTHORITY_MODE,
} from "../lib/memoryAuthority.js"
import { retrieveOwnedMemoryPromptCandidatesShadow } from "../lib/xiaocMemoryOwnedRetrievalAdapter.js"
import {
  buildProactivePushMessage,
  sendExpoPushMessage,
} from "../lib/pushNotifications.js"
import { getSummaryTrust } from "../lib/summaryPolicy.js"
import { getDiaryContextWindow } from "../lib/diaryContextWindow.js"
import {
  buildBalancedDiaryContext,
  buildDiaryCoreWritingRules,
} from "../lib/diaryWriting.js"
import {
  formatActiveConversationContext,
  normalizeActiveConversationContext,
  resolveActiveConversationContext,
} from "../lib/activeConversationContext.js"
import {
  buildOptionalContextSection,
  buildRecentMessageLedger,
  joinContextBlocks,
} from "../lib/mainChatContext.js"
import {
  buildCoreMemoryExclusionIds,
  ensureCoreMemorySnapshot,
  fetchAvailableMemoriesByIds,
  readStoredCoreMemorySnapshot,
} from "../lib/coreMemorySnapshot.js"
import {
  BP1_CACHE_KEEPALIVE_SOURCE_TYPE,
  BP1_CACHE_KEEPALIVE_TASK_TYPE,
  buildBp1CacheKeepaliveSuffix,
  getBp1CacheKeepaliveDueAt,
  isBp1CacheKeepaliveEnabled,
} from "../lib/cacheKeepalive.js"
import {
  capInactivityOpportunityAtCeiling,
  getInactivityCeilingAt,
} from "../lib/inactivityReachOut.js"
import { MAIN_CHAT_FIXED_RULES } from "../lib/mainChatFixedRules.js"
import {
  LEGACY_CORE_MEMORY_BUCKET_IDS,
} from "../lib/dynamicMemoryFilter.js"
import {
  consumeMemoryContextBudget,
  createMemoryContextBudget,
  logMemoryContextDiagnostics,
  prepareStableMemoryCandidates,
  selectDynamicMemoryContext,
  selectStableMemoryContext,
} from "../lib/memoryContextGateway.js"
import { consolidateStableMemory } from "../lib/stableMemoryConsolidation.js"
import { runMemoryEventCapture } from "../lib/memoryEventCapture.js"
import { resolveMomentImageIdentity } from "../lib/momentImageIdentity.js"
import { MOMENT_NARRATION_CONTRACT } from "../lib/momentNarration.js"
import { authorizeChatImage, assertChatImageAuthorization } from "../lib/chatImageAuthorization.js"
import { ALBUM_CONVERSATION_GUIDANCE, sharedAlbumQuery, readSharedAlbum, executeSharedAlbumTool, isRealAlbumRequest, mayPublishAlbum, albumReplyState } from "../lib/sharedAlbumChat.js"
import {
  allocateDynamicContextBudget,
  buildDeterministicHistoryEpoch,
} from "../lib/dynamicContextBudget.js"
import {
  applyProactiveEventProposals,
  normalizeProactiveAttentionCandidates,
} from "../lib/proactiveAttentionCandidates.js"
import { evaluateProactiveAttention } from "../lib/proactiveAttentionGate.js"
import {
  PROACTIVE_ATTENTION_WAKEUP_SOURCE_TYPE,
  PROACTIVE_ATTENTION_WAKEUP_TASK_TYPE,
  planProactiveAttentionWakeup,
} from "../lib/proactiveAttentionScheduler.js"
import { parseActiveContextJudgeOutput } from "../lib/activeContextJudgeOutput.js"
import { requireSavedMessageId } from "../lib/messagePersistence.js"
import {
  buildProactiveJudgeTimeAuthority,
  normalizeProactiveEventWindow,
} from "../lib/proactiveEventTemporalGrounding.js"
import {
  normalizeSummarySegments,
  selectSummarySegmentsForPrompt,
} from "../lib/summarySegments.js"
import {
  buildCachedPromptMessages,
  buildContextualPromptMessage,
  buildPromptCacheUsageLog,
  buildStablePromptMessage,
} from "../lib/promptCaching.js"
import {
  MOMENT_IMAGE_LIBRARY,
  getMomentImagePromptCatalog,
  isMomentImageCompatible,
  resolveMomentImage
} from "../lib/momentImageLibrary.js"
import {
  formatMomentSourceTimes,
  normalizeMomentCandidateForPublish,
  normalizeMomentEventTime,
} from "../lib/momentEventTime.js"
import {
  buildGeneratedFileChatOptions,
  buildGeneratedFileInstruction,
  createGeneratedAttachment,
  isGeneratedFileOutputComplete,
  parseGeneratedFileRequest,
} from "../lib/generatedFiles.js"
import {
  buildImageToolResult,
  buildMainChatImageToolOptions,
  generateChatImage,
  parseChatImageToolCall,
  persistGeneratedChatImage,
  resolveAuthorizedSourceImage,
} from "../lib/chatImageGeneration.js"
import {
  completeJudgePrefilterShadow,
  evaluateJudgePrefilterShadow,
} from "../lib/judgePrefilterShadow.js"
import {
  buildSharedContextUpdatePrompt,
  formatSharedContextForPrompt,
  getSharedContextDiagnostics,
  getSharedContextParseFailureBackoff,
  normalizeSharedContext,
  parseSharedContextUpdate,
  shouldUpdateSharedContext,
} from "../lib/sharedContext.js"
import { loadPendingSharedContextMessages } from "../lib/sharedContextStore.js"

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

const systemPrompt = fs.readFileSync(
  path.join(process.cwd(), "prompt/system.md"),
  "utf-8"
)

const relationshipPrompt = fs.readFileSync(
  path.join(process.cwd(), "prompt/relationship.md"),
  "utf-8"
)

const USER_TIMEZONE = "Asia/Shanghai"

function buildEnvironmentContext(timeZone = USER_TIMEZONE) {
  const now = new Date()
  const dateTimeParts = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(now)
  const getPart = type => dateTimeParts.find(part => part.type === type)?.value || ""
  const weekday = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    weekday: "long"
  }).format(now)
  const offset = new Intl.DateTimeFormat("en-US", {
    timeZone,
    timeZoneName: "shortOffset"
  }).formatToParts(now).find(part => part.type === "timeZoneName")?.value
    ?.replace("GMT", "UTC") || "UTC"

  return `【Environment】
当前时间：${getPart("year")}-${getPart("month")}-${getPart("day")} ${getPart("hour")}:${getPart("minute")}
星期：${weekday}
时区：${timeZone} (${offset})`
}

// --------------------
// MEMORY CACHE (NEW)
// --------------------
const memoryCache = new Map()
const memorySearchCache = new Map()
const dynamicMemoryExclusionCache = new Map()
const webSearchCache = new Map()
let lastAutomaticWebSearchAt = 0

function getLocalDateTimeParts(date = new Date(), timeZone = USER_TIMEZONE) {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hourCycle: "h23"
  }).formatToParts(date)

  return {
    year: parts.find(part => part.type === "year")?.value || "1970",
    month: parts.find(part => part.type === "month")?.value || "01",
    day: parts.find(part => part.type === "day")?.value || "01",
    hour: Number(parts.find(part => part.type === "hour")?.value || 0),
    minute: Number(parts.find(part => part.type === "minute")?.value || 0)
  }
}

function isProactiveQuietHours(date = new Date()) {
  const local = getLocalDateTimeParts(date)

  return local.hour < 7 || (local.hour === 23 && local.minute >= 30)
}

function deferOutOfQuietHours(date = new Date()) {
  if (!isProactiveQuietHours(date)) return date.toISOString()

  const local = getLocalDateTimeParts(date)
  const nextDate = new Date(`${local.year}-${local.month}-${local.day}T00:00:00+08:00`)

  if (local.hour >= 23) {
    nextDate.setUTCDate(nextDate.getUTCDate() + 1)
  }

  nextDate.setUTCMinutes(nextDate.getUTCMinutes() + 7 * 60 + Math.floor(Math.random() * 31))

  return nextDate.toISOString()
}

async function judgeActiveConversationContext({
  message,
  reply,
  previousActiveContext,
  previousProactiveCandidates,
  userMessageId,
  userMessageCreatedAt,
  recentUserSourceLedger = [],
}) {
  if (!message) {
    return {
      activeContext: resolveActiveConversationContext(previousActiveContext, null),
      proactiveEventProposals: [],
      diagnostics: {
        status: "skipped_no_message",
        parse_failed: false,
        error_code: null,
        raw_output_summary: null,
      },
    }
  }

  const normalizedPreviousContext = normalizeActiveConversationContext(previousActiveContext) || { items: [] }
  const normalizedPreviousCandidates = normalizeProactiveAttentionCandidates(previousProactiveCandidates)
  const sourceIds = [...new Set([
    ...normalizedPreviousContext.items.flatMap(item => [
      item.source_message_id,
      item.last_referenced_message_id,
    ]),
    ...(normalizedPreviousContext.mention_preferences || []).map(item => item.source_message_id),
    ...recentUserSourceLedger.map(item => item.id),
  ].filter(Boolean))]
  const sourceAliasById = new Map(sourceIds.map((id, index) => [id, `s${index}`]))
  const sourceIdAliases = Object.fromEntries(
    [...sourceAliasById.entries()].map(([id, alias]) => [alias, id])
  )
  const eventAliasById = new Map(
    normalizedPreviousCandidates.map((candidate, index) => [candidate.event_id, `e${index}`])
  )
  const eventIdAliases = Object.fromEntries(
    [...eventAliasById.entries()].map(([id, alias]) => [alias, id])
  )

  const stableJudgeInstructions = `
你是 XiaoC 的对话连续性判断器。只解释当前用户消息的语义，并更新短期上下文和现实事件候选；不要判断事件是否值得主动回访。

只输出无空格 compact JSON：{"p":[],"c":"="} 或 {"p":[],"c":{"i":[],"m":[]}}。p 是 proactive_event_proposals 的短格式，c 是 active_context；先 p 后 c，不输出解释。

p proposal 格式：{"a":"c|u","id":null,"d":"事件","s":"p|w|o|c|x|u","w":[null,null],"g":"e|r|i","ev":"原文","u":null,"f":[false,"n|l|m","l|m|h",false,false]}
- a：c=create，u=update；id=matched_event_id；s：p=planned,w=waiting,o=ongoing,c=completed,x=cancelled,u=unknown。
- w=[local start,local end]；g：e=user_explicit_time,r=relative_to_user_message,i=insufficient_time_evidence。
- matched update 的 u=[kind,explicitness,evidence_text,time_evidence_text]；kind：c=completed,x=cancelled,r=rescheduled,p=planned,o=ongoing,g=result,h=other；explicitness：e=explicit,i=implicit,n=none。create 时 u=null。
- f=[result_expected,result_uncertainty,significance,routine,immediate_continuation]；uncertainty n/l/m，significance l/m/h。

c 格式：{"i":[{"t":"topic","c":"context","s":"a|w|r","k":"t|p|w|u","src":"source ID","ref":"last referenced ID","e":"原文"}],"m":[]}
- item s：a=active,w=waiting,r=resolved；k：t=transient,p=plan,w=waiting,u=unresolved。
- mention preference：{"t":"topic","a":"s|a","q":"u|a","g":"s|f","src":"消息ID","e":"原文"}；a=suppress/allow，q=unsolicited_check_in/all_mentions，g=soft/firm。
- 如果本轮不需要改变任何 active item 或 mention preference，c 必须只输出字符串 "="，由代码完整沿用上一版；不要重复输出未变化的 c。
- 只有确实新增、更新、解决、删除 item 或改变 mention preference 时才输出完整 c object。proposal 有变化不代表 c 必须变化；两者按各自语义判断。
- proposal 的 source_message_id 固定由代码补成当前用户消息ID，不要输出 src。create 必须输出 d、ev；matched update 可省略 d、ev，代码分别沿用 existing description 与 u 的 evidence。没有 proposal/item/preference 就用空数组；其他无意义的空字段不要添加。

Active Context：
- c.i 是更新后的完整状态而非增量，最多4项；src 是最初来源 user 消息，ref 是她最近一次明确提到该事项的消息。
- topic≤24字、context≤90字、source_evidence≤36字；不要复述整条消息。只保留正在进行、近期计划、等待结果或未解决且短期仍会继续聊的具体事项。寒暄、已聊完的生活碎片、长期事实、总结和纯评价不加入。
- 暂时换题不等于结束：未完成旧项原样保留。仅当用户明确完成/取消/不再需要、得到结果、新事实覆盖旧事实或事项明显失去短期价值时删除或替换；本轮明确结束可标 resolved。
- 新增项只能引用 user source ledger 中真实 user 消息及连续原文。assistant、Memory、Summary、推断、玩笑或自述不能创建事实。已有项沿用 source_message_id；只有当前用户明确提及或更新时，才推进 last_referenced_message_id 并引用当前证据。
- 不要仅凭“小C刚刚回复”中关于更早历史的自我陈述写入“小C以前说过/做过”的事实，除非真实 user 消息明确确认。
- 保留事项不等于允许主动提及；没有事项返回空数组，不凑数。
- c.m 记录用户明确要求“不再主动反复问/提”或明确恢复讨论。
- 普通否定、不回答、换题或感受改善不构成 suppress；必须是“你别老问”这类对小C提及方式的明确要求。suppress 默认只约束无新证据的主动检查，不删除事实或永久禁聊；用户主动重提仍正常回应。证据只能来自当前消息，或 ledger 中尚未结构化的明确边界；allow 只能来自当前消息。未改变的 preference 原样保留。

Proactive event proposals：
- 最多3项；捕获当前用户明确表达、具有可追踪生命周期的现实事件或更新（未来安排、预约、deadline、等待结果、开始、完成、取消）。闲聊、即时情绪和无后续生命周期的即时对话延续返回空数组。多项独立事件分别输出。
- 只做语义捕获，不做 worthiness、capacity 或发送判断。follow_up_profile 只描述结果预期/不确定性、意义、日常性和是否即时延续。
- 新事件的身份和事实必须由当前 user message 支持；source_message_id 必须是当前消息，source_evidence 必须是当前原文中直接支持身份、时间或状态的连续片段。Memory、Summary、Core、检索、Active Context 和 assistant 不能创建或刷新新事件。
- 同一现实事件复用已有 event_id；matched_event_id 只能选择已有 ID。matched update 必须给 user_update；其 evidence_text/time_evidence_text 必须逐字来自当前消息。紧邻 assistant 若只明确询问一个 open event，可帮助确定 existing identity，但不能提供新状态或时间事实。
- 例如 assistant 明确询问唯一已有事件，用户回答“没呢，三点多再去”，应匹配该 event，kind=rescheduled，证据和新时间只取自这条用户消息；不能因省略事件名漏掉更新。
- 现有事件的 completed/cancelled/ongoing/rescheduled 更新必须优先输出，不受 candidate 已满、窗口已过、年龄或 attention_status 影响。completed/cancelled 必须 kind 对应且 explicitness=explicit；症状改善、感受、评价或背景变化不等于事件本身完成/取消。
- “现在开始/还在做”等已有事件状态也必须输出 kind=ongoing 和逐字 evidence，不能只更新 Active Context。
- terminal/closed 事件不得被普通消息 reopen，也不得无新证据复制成新 UUID；只有用户明确表达新的 occurrence 才可新建。
- 极短省略式更新只有在近期上下文存在明确且唯一 referent 时才匹配；多个 candidate 合理则 matched_event_id=null，绝不猜。明确说出事件身份时可匹配较旧事件。
- “做好啦/结束啦/不去了/弄完了”都适用上述唯一 referent 规则；语言理解由你完成，不要求固定措辞命中。
- description≤80字，只写现实事件；state 仅 planned/waiting/ongoing/completed/cancelled/unknown。
- local_interpreted_window 使用 Asia/Shanghai 墙上时间 YYYY-MM-DDTHH:mm:ss（无 Z）。相对时间锚定真实 user message 时间；时间缺失或证据不足则相应边界为 null，绝不使用 1970 或编造精确分钟。start 是最早合理回访时机，end 是最晚仍有意义时机，start≤end；代码负责转 UTC。
- 示例：“周五早上要考试了”应捕获1个 planned 事件；“周日中午和朋友吃饭，下午去做脸”应捕获2个独立事件；“明天一早交销量表，然后做客户信息统计”应捕获2个独立事件；普通寒暄或“我去洗澡等会回来”通常返回空数组。
`
  const dynamicJudgeInput = `她刚刚说：${trimText(message, 800)}

小C刚刚回复：${trimText(reply, 600)}

上一版 active context（同上 c 短键；旧项没有 e 时直接沿用）：
${JSON.stringify((() => {
  const context = normalizedPreviousContext
  return {
    i: context.items.map(item => ({
      t: item.topic,
      c: item.context,
      s: ({ active: "a", waiting: "w", resolved: "r" })[item.status] || "a",
      k: ({ transient: "t", plan: "p", waiting: "w", unresolved: "u" })[item.kind] || "t",
      src: sourceAliasById.get(item.source_message_id) || item.source_message_id,
      ref: sourceAliasById.get(item.last_referenced_message_id) || item.last_referenced_message_id,
    })),
    m: (context.mention_preferences || []).map(item => ({
      t: item.topic,
      a: item.action === "allow" ? "a" : "s",
      q: item.scope === "all_mentions" ? "a" : "u",
      g: item.strength === "firm" ? "f" : "s",
      src: sourceAliasById.get(item.source_message_id) || item.source_message_id,
    })),
  }
})())}

已有 candidates（id 使用 e 短别名；d=description,s=state,a=attention,w=expected UTC,m=last user message,at=last user time）：
${JSON.stringify(normalizedPreviousCandidates.map(candidate => ({
  id: eventAliasById.get(candidate.event_id) || candidate.event_id,
  d: trimText(candidate.description, 100),
  s: candidate.state,
  a: candidate.attention_status,
  w: [candidate.expected_window?.start || null, candidate.expected_window?.end || null],
  m: candidate.last_user_update?.message_id || null,
  at: candidate.last_user_update?.created_at || null,
})))}

当前用户消息ID：${sourceAliasById.get(userMessageId) || userMessageId || "unknown"}

时间权威：
${JSON.stringify(buildProactiveJudgeTimeAuthority({
  serverNow: new Date().toISOString(),
  userMessageCreatedAt,
}))}

近期 user source ledger（id 使用 s 短别名，只用于校验 Active provenance；输出时原样引用别名）：
${JSON.stringify(recentUserSourceLedger.map(item => ({
  ...item,
  id: sourceAliasById.get(item.id) || item.id,
})))}
`
  const raw = await callLLM(
    [
      { role: "system", content: stableJudgeInstructions },
      { role: "user", content: dynamicJudgeInput },
    ],
    AI_MODELS.memoryJudge,
    {
      max_tokens: 1800,
      temperature: 0,
      response_format: { type: "json_object" },
    }
  )
  const parsed = parseActiveContextJudgeOutput(raw.reply, {
    finishReason: raw.finishReason,
    sourceMessageId: userMessageId,
    existingCandidates: normalizedPreviousCandidates,
    previousActiveContext,
    eventIdAliases,
    sourceIdAliases,
  })
  parsed.diagnostics.usage = {
    request_purpose: "active_context_and_proactive_event_judge",
    model: AI_MODELS.memoryJudge,
    ...buildPromptCacheUsageLog(raw.usage),
  }
  console.log("AI TASK USAGE:", parsed.diagnostics.usage)
  const groundedResults = parsed.proactiveEventProposals.map(proposal => (
    normalizeProactiveEventWindow(proposal, {
      serverNow: new Date().toISOString(),
      userMessageCreatedAt,
      userMessage: message,
    })
  ))
  const groundedProposals = groundedResults.map(result => result.proposal)
  parsed.diagnostics.proposal_results = parsed.diagnostics.proposal_results.map(item => {
    const grounded = groundedProposals.find(proposal => proposal.proposal_index === item.index)
    return {
      ...item,
      raw_action: item.action,
      normalized_action: grounded?.action || item.normalized_action || null,
      time_grounding_source: grounded?.time_grounding?.source || null,
      local_interpreted_window: grounded?.time_grounding?.local_interpreted_window || null,
      utc_normalized_window: grounded?.time_grounding?.utc_normalized_window || null,
      grounding_error_code: groundedResults.find(result => (
        result.proposal.proposal_index === item.index
      ))?.errorCode || null,
      missing_user_message_time: Boolean(grounded?.time_grounding?.missing_user_message_time),
    }
  })
  const activeProvenanceDiagnostics = []
  const activeContext = resolveActiveConversationContext(
      previousActiveContext,
      parsed.activeContext,
      {
        currentUserMessageId: userMessageId,
        userSourceLedger: recentUserSourceLedger,
        provenanceDiagnostics: activeProvenanceDiagnostics,
      }
    )
  return {
    activeContext,
    activeProvenanceDiagnostics,
    proactiveEventProposals: groundedProposals,
    diagnostics: parsed.diagnostics,
  }
}

async function updateActiveConversationContext({
  user_id,
  user_message_id,
  user_message_created_at,
  assistant_message_id,
  message,
  reply,
  previous_active_context,
  previous_proactive_candidates = [],
  conversation_id,
  recent_user_source_ledger = [],
  contextual_assistant_message = null,
  persist_active_context = true,
}) {
  let nextActiveContext = resolveActiveConversationContext(
    previous_active_context,
    null
  )
  let proactiveCandidates = normalizeProactiveAttentionCandidates(
    previous_proactive_candidates
  )
  let proactiveMergeDiagnostics = { merge_action: "none", proposals: [] }
  let activeProvenanceDiagnostics = []
  let judgeDiagnostics = {
    status: "not_evaluated",
    parse_failed: false,
    error_code: null,
    raw_output_summary: null,
  }
  const judgePrefilter = evaluateJudgePrefilterShadow({
    message,
    previousActiveContext: previous_active_context,
    previousProactiveCandidates: proactiveCandidates,
    contextualAssistantMessage: contextual_assistant_message,
  })
  let judgePrefilterDiagnostics = completeJudgePrefilterShadow({
    prefilter: judgePrefilter,
    previousActiveContext: previous_active_context,
    nextActiveContext,
    mergeDiagnostics: proactiveMergeDiagnostics,
  })

  try {
    const judged = await judgeActiveConversationContext({
      message,
      reply,
      previousActiveContext: previous_active_context,
      previousProactiveCandidates: proactiveCandidates,
      userMessageId: user_message_id,
      userMessageCreatedAt: user_message_created_at,
      recentUserSourceLedger: recent_user_source_ledger,
    })
    nextActiveContext = judged.activeContext
    activeProvenanceDiagnostics = judged.activeProvenanceDiagnostics
    judgeDiagnostics = judged.diagnostics
    if (Array.isArray(judged.proactiveEventProposals)) {
      const applied = applyProactiveEventProposals({
        candidates: proactiveCandidates,
        proposals: judged.proactiveEventProposals,
        sourceMessage: {
          id: user_message_id,
          role: "user",
          content: message,
          created_at: user_message_created_at,
        },
        conversationId: conversation_id,
        recentUserSourceLedger: recent_user_source_ledger,
        contextualAssistantMessage: contextual_assistant_message,
      })
      proactiveCandidates = applied.candidates
      const accepted = applied.diagnostics.filter(item => item.admission_result === "accepted")
      proactiveMergeDiagnostics = {
        merge_action: applied.diagnostics.length ? "batch_processed" : "none",
        proposal_count: judgeDiagnostics.proposal_count || 0,
        parsed_proposal_count: judgeDiagnostics.parsed_proposal_count || 0,
        accepted_proposal_count: accepted.length,
        rejected_proposal_count: (judgeDiagnostics.proposal_count || 0) - accepted.length,
        proposals: [
          ...(judgeDiagnostics.proposal_results || []).filter(item => item.admission_result === "rejected"),
          ...applied.diagnostics,
        ],
      }
    } else {
      proactiveMergeDiagnostics = {
        event_id: null,
        event_state: null,
        merge_action: "parse_failed",
        matched_event_id: null,
        source_message_ids: [],
        last_user_update_message_id: null,
        expected_window: { start: null, end: null },
        attention_status: null,
        error_code: judgeDiagnostics.error_code,
        raw_output_summary: judgeDiagnostics.raw_output_summary,
      }
    }
    judgePrefilterDiagnostics = completeJudgePrefilterShadow({
      prefilter: judgePrefilter,
      previousActiveContext: previous_active_context,
      nextActiveContext,
      mergeDiagnostics: proactiveMergeDiagnostics,
    })
  } catch (err) {
    console.error("active conversation context judge failed:", err)
    judgeDiagnostics = {
      status: "judge_failed",
      parse_failed: false,
      error_code: "judge_request_failed",
      raw_output_summary: String(err?.message || err || "").slice(0, 280),
    }
    proactiveMergeDiagnostics = {
      event_id: null,
      merge_action: "judge_failed",
      error_code: judgeDiagnostics.error_code,
    }
    judgePrefilterDiagnostics = {
      ...judgePrefilterDiagnostics,
      judge_actually_called: true,
      judge_failed: true,
      dangerous_false_skip: false,
    }
  }

  if (persist_active_context) {
    try {
      const evaluatedAt = new Date().toISOString()
      const proactiveDiagnostics = proactiveCandidates.map(candidate => {
        const gate = evaluateProactiveAttention(candidate, { now: evaluatedAt })
        const mergeResult = (proactiveMergeDiagnostics.proposals || [])
          .find(item => item.resulting_event_id === candidate.event_id)
        return {
          event_id: candidate.event_id,
          event_state: candidate.state,
          merge_action: mergeResult
            ? mergeResult.merge_action
            : "carried_forward",
          matched_event_id: mergeResult
            ? mergeResult.matched_event_id
            : candidate.event_id,
          source_message_ids: candidate.source_message_ids,
          last_user_update_message_id: candidate.last_user_update.message_id,
          expected_window: candidate.expected_window,
          attention_status: candidate.attention_status,
          eligible_for_proactive_attention: gate.eligible_for_proactive_attention,
          gate_reason: gate.reason,
          confidence: gate.confidence,
          hard_rejection: gate.hard_rejection,
          rejection_type: gate.rejection_type,
          gate_worthiness_reason: gate.worthiness_reason,
          evaluated_at: gate.evaluated_at,
        }
      })
      const acceptedEventIds = new Set(
        (proactiveMergeDiagnostics.proposals || [])
          .filter(item => item.admission_result === "accepted" && item.resulting_event_id)
          .map(item => item.resulting_event_id)
      )
      const schedulingDiagnostics = []
      for (const candidate of proactiveCandidates.filter(item => acceptedEventIds.has(item.event_id))) {
        const decision = planProactiveAttentionWakeup(candidate, { now: evaluatedAt })
        const scheduling = {
          event_id: candidate.event_id,
          candidate_updated_at: candidate.updated_at,
          ...decision,
        }
        try {
          if (decision.scheduled) {
            const { data, error } = await supabase
              .from("xiaoc_proactive_tasks")
              .upsert(
                {
                  user_id,
                  type: PROACTIVE_ATTENTION_WAKEUP_TASK_TYPE,
                  source_type: PROACTIVE_ATTENTION_WAKEUP_SOURCE_TYPE,
                  source_id: candidate.event_id,
                  status: "pending",
                  due_at: decision.scheduled_for,
                  conversation_id,
                  reason: "在候选事件进入合理关注窗口时重新执行 Shadow Gate。",
                  payload: {
                    execution_mode: "shadow",
                    event_id: candidate.event_id,
                    candidate_updated_at: candidate.updated_at,
                    scheduled_for: decision.scheduled_for,
                    scheduled_from_assistant_message_id: assistant_message_id,
                  },
                  completed_at: null,
                  message_id: null,
                  last_error: null,
                  updated_at: evaluatedAt,
                },
                { onConflict: "user_id,type,source_type,source_id" }
              )
              .select("id,due_at,status")
              .single()
            if (error) throw error
            scheduling.task_id = data.id
          } else {
            const { error } = await supabase
              .from("xiaoc_proactive_tasks")
              .update({
                status: "skipped",
                last_error: decision.reason,
                updated_at: evaluatedAt,
              })
              .eq("user_id", user_id)
              .eq("type", PROACTIVE_ATTENTION_WAKEUP_TASK_TYPE)
              .eq("source_type", PROACTIVE_ATTENTION_WAKEUP_SOURCE_TYPE)
              .eq("source_id", candidate.event_id)
              .eq("status", "pending")
            if (error) throw error
          }
        } catch (scheduleError) {
          scheduling.scheduled = false
          scheduling.reason = "schedule_persist_failed"
          scheduling.error = String(scheduleError?.message || scheduleError || "").slice(0, 180)
        }
        schedulingDiagnostics.push(scheduling)
      }
      await saveActiveConversationContext(
        assistant_message_id,
        nextActiveContext,
        {
          candidates: proactiveCandidates,
          diagnostics: proactiveDiagnostics,
          mergeDiagnostics: proactiveMergeDiagnostics,
          judgeDiagnostics,
          judgePrefilterDiagnostics,
          activeProvenanceDiagnostics,
          schedulingDiagnostics,
        }
      )
    } catch (err) {
      console.error("active conversation context save failed:", err)
    }
  }

  return {
    activeContext: nextActiveContext,
    proactiveCandidates,
    proactiveMergeDiagnostics,
  }
}

function getLastConversationState(message, reply) {
  const text = `${message || ""}\n${reply || ""}`
  const conversationEndPattern = /(晚安|先睡(?:了|啦|觉)?|去睡(?:了|啦|觉)?|睡觉(?:了|去)?|明天(?:再)?聊|去休息(?:了|啦)?|先休息(?:了|啦)?|回头聊|先忙(?:了|去)?|拜拜)/

  return conversationEndPattern.test(text) ? "conversation_end" : "open"
}

async function getInactivityReachOutMode(user_id) {
  const { data, error } = await supabase
    .from("user_state")
    .select("inactivity_reach_out_mode")
    .eq("user_id", user_id)
    .maybeSingle()

  if (error) {
    if (error.code === "42703") return DEFAULT_INACTIVITY_REACH_OUT_MODE
    throw error
  }

  return normalizeInactivityReachOutMode(data?.inactivity_reach_out_mode)
}

function getInactivityReachOutDueAt(lastConversationState = "open", mode = "normal", anchorAt = new Date()) {
  const delayMinutes = getInactivityReachOutDelayMinutes(mode, lastConversationState)

  if (delayMinutes === null) return null

  return deferOutOfQuietHours(new Date(capInactivityOpportunityAtCeiling(
    new Date(Date.now() + delayMinutes * 60 * 1000), anchorAt
  )))
}

async function enqueueInactivityReachOutTask({
  user_id,
  conversation_id,
  user_message_id,
  assistant_message_id,
  message,
  reply,
}) {
  if (!user_message_id || !conversation_id) return null

  const scheduledAt = new Date().toISOString()
  const lastConversationState = getLastConversationState(message, reply)
  const reachOutMode = await getInactivityReachOutMode(user_id)

  await supabase
    .from("xiaoc_proactive_tasks")
    .update({
      status: "skipped",
      last_error: "用户有了新的对话，已重新计算主动靠近时间",
      updated_at: scheduledAt,
    })
    .eq("user_id", user_id)
    .eq("type", "inactivity_reach_out")
    .eq("status", "pending")

  if (reachOutMode === "off") {
    console.log("INACTIVITY REACH-OUT SKIPPED: disabled")
    return null
  }

  let silenceAnchorAt = scheduledAt
  const silenceAnchorMessageId = assistant_message_id || user_message_id
  if (assistant_message_id) {
    const { data: anchorMessage, error: anchorError } = await supabase
      .from("messages")
      .select("created_at")
      .eq("user_id", user_id)
      .eq("id", assistant_message_id)
      .maybeSingle()
    if (anchorError) throw anchorError
    if (anchorMessage?.created_at) silenceAnchorAt = anchorMessage.created_at
  }
  const dueAt = getInactivityReachOutDueAt(lastConversationState, reachOutMode, silenceAnchorAt)

  const { data, error } = await supabase
    .from("xiaoc_proactive_tasks")
    .upsert(
      {
        user_id,
        type: "inactivity_reach_out",
        source_type: "message",
        source_id: user_message_id,
        status: "pending",
        due_at: dueAt,
        conversation_id,
        reason: "她暂时没有继续聊天，小C过一阵子自然主动靠近。",
        payload: {
          scheduled_at: scheduledAt,
          user_message_id,
          assistant_message_id,
          user_message: trimText(message, 600),
          assistant_reply: trimText(reply, 500),
          last_conversation_state: lastConversationState,
          reach_out_mode: reachOutMode,
          attempt_index: 1,
          silence_root_user_message_id: user_message_id,
          silence_anchor_message_id: silenceAnchorMessageId,
          silence_anchor_at: silenceAnchorAt,
          silence_ceiling_at: getInactivityCeilingAt(silenceAnchorAt),
          prior_decline_count: 0,
          reconsideration_count: 0,
          previous_proactive_message_ids: [],
        },
        completed_at: null,
        message_id: null,
        last_error: null,
        updated_at: scheduledAt,
      },
      { onConflict: "user_id,type,source_type,source_id" }
    )
    .select("id,due_at,status")
    .single()

  if (error) throw error

  return data
}

async function enqueueBp1CacheKeepalive({
  user_id,
  conversation_id,
  user_message_id,
  model,
  activity_at = new Date(),
}) {
  if (!isBp1CacheKeepaliveEnabled()) return null
  if (!user_message_id || !conversation_id) return null
  const scheduledAt = new Date(activity_at).toISOString()

  await supabase
    .from("xiaoc_proactive_tasks")
    .update({ status: "skipped", last_error: "superseded_by_new_main_chat_activity", updated_at: scheduledAt })
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .eq("type", BP1_CACHE_KEEPALIVE_TASK_TYPE)
    .eq("status", "pending")

  const { data, error } = await supabase
    .from("xiaoc_proactive_tasks")
    .upsert({
      user_id,
      type: BP1_CACHE_KEEPALIVE_TASK_TYPE,
      source_type: BP1_CACHE_KEEPALIVE_SOURCE_TYPE,
      source_id: user_message_id,
      status: "pending",
      due_at: getBp1CacheKeepaliveDueAt(activity_at),
      conversation_id,
      reason: "Refresh the active conversation BP1 cache once after real chat activity.",
      payload: {
        activity_message_id: user_message_id,
        activity_at: scheduledAt,
        model: normalizeChatModel(model),
      },
      completed_at: null,
      message_id: null,
      last_error: null,
      updated_at: scheduledAt,
    }, { onConflict: "user_id,type,source_type,source_id" })
    .select("id,due_at,status")
    .single()

  if (error) throw error
  return data
}

// --------------------
// Save Message
// --------------------
async function saveMessage(
  user_id,
  role,
  content,
  conversation_id,
  metadata = {},
  selfCallHeaders = {},
) {
  const res = await fetch(`${process.env.BASE_URL}/api/add-message`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...selfCallHeaders,
    },
    body: JSON.stringify({
      user_id,
      role,
      content,
      conversation_id,
      metadata,
    })
  })

  const data = await res.json().catch(() => null)
  return requireSavedMessageId({
    ok: res.ok,
    status: res.status,
    payload: data,
    role,
  })
}

async function sendNormalChatPush({
  user_id,
  conversation_id,
  message_id,
  content,
}) {
  const { data: pushState, error } = await supabase
    .from("user_state")
    .select("push_token,push_notifications_enabled,push_preview_enabled")
    .eq("user_id", user_id)
    .maybeSingle()

  if (error?.code === "42703") {
    return { attempted: false, delivered_to_expo: false, reason: "push_schema_missing" }
  }
  if (error) throw error
  if (!pushState?.push_notifications_enabled || !pushState?.push_token) {
    return { attempted: false, delivered_to_expo: false, reason: "push_disabled_or_unregistered" }
  }

  return sendExpoPushMessage(
    buildProactivePushMessage({
      token: pushState.push_token,
      content,
      previewEnabled: pushState.push_preview_enabled !== false,
      data: {
        conversationId: conversation_id,
        messageId: String(message_id),
        messageType: "normal_chat",
      },
    }),
    { accessToken: process.env.EXPO_ACCESS_TOKEN || "" },
  )
}

async function getLatestConversationContinuity(user_id, conversation_id) {
  const { data, error } = await supabase
    .from("messages")
    .select("metadata")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .eq("role", "assistant")
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(20)

  if (error) {
    throw error
  }

  let activeContext = null
  let proactiveCandidates = null
  for (const message of data || []) {
    if (!activeContext) {
      activeContext = normalizeActiveConversationContext(
        message.metadata?.activeConversationContext
      )
    }
    if (
      proactiveCandidates === null
      && Array.isArray(message.metadata?.proactiveAttentionCandidates)
    ) {
      proactiveCandidates = normalizeProactiveAttentionCandidates(
        message.metadata.proactiveAttentionCandidates
      )
    }
    if (activeContext && proactiveCandidates !== null) break
  }

  return {
    activeContext: activeContext || { items: [] },
    proactiveCandidates: proactiveCandidates || [],
  }
}

async function saveActiveConversationContext(messageId, context, proactiveShadow = null) {
  if (!messageId) return false

  const normalized = normalizeActiveConversationContext(context)
  if (!normalized) return false

  const { data: message, error: readError } = await supabase
    .from("messages")
    .select("metadata")
    .eq("id", messageId)
    .maybeSingle()

  if (readError) throw readError

  const { error } = await supabase
    .from("messages")
    .update({
      metadata: {
        ...(message?.metadata || {}),
        activeConversationContext: normalized,
        ...(proactiveShadow
          ? {
              proactiveAttentionCandidates: normalizeProactiveAttentionCandidates(
                proactiveShadow.candidates
              ),
              proactiveAttentionDiagnostics: proactiveShadow.diagnostics || [],
              proactiveAttentionShadow: {
                mode: "shadow",
                merge: proactiveShadow.mergeDiagnostics || null,
                judge: proactiveShadow.judgeDiagnostics || null,
                prefilter: proactiveShadow.judgePrefilterDiagnostics || null,
                active_provenance: proactiveShadow.activeProvenanceDiagnostics || [],
                scheduling: proactiveShadow.schedulingDiagnostics || [],
                evaluated_at: new Date().toISOString(),
              },
            }
          : {}),
      },
    })
    .eq("id", messageId)

  if (error) throw error
  return true
}

async function saveUserMessage(
  user_id,
  content,
  conversation_id,
  clientMessageId = "",
  imageUrls = [],
  imageKinds = [],
  fileInfo = null,
  userVoice = null,
  selfCallHeaders = {},
) {
  const metadata = {}

  if (clientMessageId) {
    metadata.clientMessageId = clientMessageId
  }

  if (imageUrls.length > 0) {
    metadata.imageUrl = imageUrls[0]
    metadata.imageUrls = imageUrls
    metadata.imageKinds = imageKinds
  }

  if (fileInfo?.fileName) {
    metadata.fileName = fileInfo.fileName
    metadata.fileMimeType = fileInfo.fileMimeType || null
    metadata.fileSize = fileInfo.fileSize || null
  }

  const normalizedUserVoice = normalizeUserVoiceAsset(userVoice)
  if (normalizedUserVoice) metadata.userVoice = normalizedUserVoice

  const res = await fetch(`${process.env.BASE_URL}/api/add-message`, {
    method: "POST",
    headers: {
      "Content-Type": "application/json",
      ...selfCallHeaders,
    },
    body: JSON.stringify({
      user_id,
      role: "user",
      content,
      conversation_id,
      metadata
    })
  })

  const data = await res.json().catch(() => null)
  return requireSavedMessageId({
    ok: res.ok,
    status: res.status,
    payload: data,
    role: "user",
  })
}

async function findExistingClientTurn(user_id, conversation_id, clientMessageId) {
  if (!clientMessageId) return null

  const { data: userMessage, error: userError } = await supabase
    .from("messages")
    .select("id, content, created_at")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .eq("role", "user")
    .contains("metadata", { clientMessageId })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()

  if (userError) throw userError
  if (!userMessage) return null

  const { data: assistantMessage, error: assistantError } = await supabase
    .from("messages")
    .select("id, content, metadata, created_at")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .eq("role", "assistant")
    .contains("metadata", { replyToUserMessageId: userMessage.id })
    .order("created_at", { ascending: true })
    .limit(1)
    .maybeSingle()

  if (assistantError) throw assistantError

  return { userMessage, assistantMessage: assistantMessage || null }
}

// --------------------
// Get Recent History
// --------------------
async function getRecentMessages(user_id, conversation_id, limit = 20) {
  const { data } = await supabase
    .from("messages")
    .select("id, role, content, created_at, metadata")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .order("created_at", { ascending: false })
    .order("id", { ascending: false })
    .limit(limit)

  if (!data) return []
  return data.reverse().map(item => {
    const content = normalizeAssistantOutput(item)

    const modalityAwareContent = item.role === "user"
      ? formatUserVoiceForPrompt(content, item.metadata?.userVoice)
      : content

    const generatedImageContext = Array.isArray(item.metadata?.attachments) &&
      item.metadata.attachments.some(attachment => attachment?.type === "generated_image")
      ? `\n\n[小C在这条消息生成了一张图片；可编辑引用消息 ID: ${item.id}]`
      : ""
    const historicalContent = item.metadata?.imageDescription
      ? `${modalityAwareContent}\n\n[图片背景信息]: ${item.metadata.imageDescription}`
      : `${modalityAwareContent}${generatedImageContext}`

    return {
      id: item.id,
      role: item.role,
      content: historicalContent,
      created_at: item.created_at,
      metadata: item.metadata,
    }
  })
}

function shouldUpdateRollingSummary(messageCount, historySize) {
  return (
    (
      messageCount >= SUMMARY_POLICY.minMessages &&
      messageCount % SUMMARY_POLICY.intervalMessages === 0
    ) ||
    historySize > SUMMARY_POLICY.forceHistoryChars
  )
}

async function getDiaryContextMessages(user_id, conversation_id, triggerAt) {
  const window = getDiaryContextWindow(triggerAt, USER_TIMEZONE)

  const { data } = await supabase
    .from("messages")
    .select("role, content, created_at")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .gte("created_at", window.start)
    .lte("created_at", window.end)
    .order("created_at", { ascending: true })
    .limit(CONTEXT_BUDGET.diaryContextSafetyLimit)

  if (!data) return []
  return data.map(item => ({
    ...item,
    content: normalizeAssistantOutput(item),
  }))
}

async function getMomentContextMessages(user_id, conversation_id, limit = CONTEXT_BUDGET.momentContextMessages) {
  const { data } = await supabase
    .from("messages")
    .select("id, role, content, created_at, metadata")
    .eq("user_id", user_id)
    .eq("conversation_id", conversation_id)
    .order("created_at", { ascending: false })
    .limit(limit)

  if (!data) return []
  return data.reverse().map(item => ({
    ...item,
    content: normalizeAssistantOutput(item),
  }))
}

async function getRetainedMomentMaterials(user_id, now = new Date()) {
  const since = new Date(
    now.getTime() - MOMENT_MATERIAL_RETENTION_HOURS * 60 * 60 * 1000
  ).toISOString()
  const { data, error } = await supabase
    .from("messages")
    .select("id,conversation_id,role,content,created_at,metadata")
    .eq("user_id", user_id)
    .eq("role", "user")
    .gte("created_at", since)
    .order("created_at", { ascending: false })
    .limit(MOMENT_MATERIAL_FETCH_LIMIT)

  if (error) throw error
  return assignMomentMaterialAliases(selectRetainedMomentMaterials(data || [], { now }))
}

function formatMessagesForDiaryContext(messages = []) {
  return buildBalancedDiaryContext(messages, {
    maxChars: CONTEXT_BUDGET.diaryContextChars,
    timeZone: USER_TIMEZONE,
  })
}

function formatMessagesForMomentContext(
  messages = [],
  charLimit = CONTEXT_BUDGET.momentContextChars,
  sourceMaterials = [],
) {
  const materialsById = new Map(sourceMaterials.map(item => [item.messageId, item]))
  const formatted = messages
    .filter(item => item?.content)
    .map(item => {
      const speaker = item.role === "assistant" ? "小C" : "她"
      const source = item.role === "user" ? materialsById.get(String(item.id)) : null
      const sourceHeader = source
        ? `[${source.alias}] user_message_id=${source.messageId} created_at=${source.createdAt || "unknown"}\n`
        : ""
      const imageContext = source?.imageDescription
        ? `\n[该消息图片独立描述]：${source.imageDescription}`
        : ""

      const sourceTimes = source ? formatMomentSourceTimes(source.createdAt) : null
      const sourceLocalTime = sourceTimes?.shanghai
        ? ` source_time_shanghai=${sourceTimes.shanghai}`
        : ""

      const provenanceHeader = source
        ? `${sourceHeader.trimEnd()}${sourceLocalTime}\n`
        : ""

      return `${provenanceHeader}${speaker}：${trimText(item.content, 500)}${imageContext}`
    })
    .join("\n\n")

  return trimText(formatted, charLimit)
}

async function getStableMemories(user_id) {
  const { data, error } = await supabase
    .from("memories")
    .select("id, content, metadata, created_at")
    .eq("user_id", user_id)
    .order("created_at", { ascending: false })
    .limit(80)

  if (error || !data) {
    if (error) {
      console.error("stable memory load failed:", error)
    }

    return []
  }

  return prepareStableMemoryCandidates(data)
}

// --------------------
// MEMORY (NEW LOGIC)
// --------------------
function buildMemorySearchQuery(history, message) {
  const recentUserMessages = (history || [])
    .filter(item => item.role === "user")
    .slice(-3)
    .map(item => item.content)
    .filter(Boolean)

  return trimText(
    [...recentUserMessages, message]
      .join("\n")
      .trim(),
    600
  )
}

function memoryUrl(pathname, query = {}, authorityMode = getMemoryAuthorityMode()) {
  assertOmbreAuthority(authorityMode)
  const url = new URL(pathname, AI_ENDPOINTS.memoryBaseUrl)

  Object.entries(query).forEach(([key, value]) => {
    if (value !== null && value !== undefined && value !== "") {
      url.searchParams.set(key, String(value))
    }
  })

  return url.toString()
}

async function getMemorySmart(
  user_id,
  message,
  conversation_id,
  history = [],
  options = {}
) {
  assertOmbreAuthority(options.authorityMode ?? getMemoryAuthorityMode())
  console.log("CONVERSATION ID:", conversation_id);
  console.log("CACHE KEYS:", [...memorySearchCache.keys()]);

  const key = `${user_id}`;
  const memorySearchQuery = buildMemorySearchQuery(history, message)
  const dynamicCacheKey = [
    conversation_id,
    normalizeCacheText((options.excludedBucketIds || []).join(","), 220),
    normalizeCacheText([
      ...(options.recentTexts || []),
      ...(options.activeTexts || []),
      ...(options.summaryTexts || []),
      ...(options.coreTexts || []),
    ].join("\n"), 360),
    options.memoryBudget?.remainingChars ?? "unbounded",
    normalizeCacheText(
      memorySearchQuery,
      CACHE_POLICY.dynamicMemoryKeyChars
    )
  ].join(":");

  let pinMemory = [];
  let dynamicMemory = [];
  let dynamicMemoryDiagnostics = [];

  // ==========================
  // 1. PIN memory cache
  // ==========================

  if (options.includePinned !== false) {
    const cachedPinMemory =
      memoryCache.get(key);

  if (
    cachedPinMemory &&
    Date.now() - cachedPinMemory.createdAt <
      CACHE_POLICY.pinMemoryTtlMs
  ) {

    console.log("PIN CACHE HIT");

    pinMemory = cachedPinMemory.value;

  } else {

    if (cachedPinMemory) {
      memoryCache.delete(key);
      console.log("PIN CACHE EXPIRED");
    }

    console.log("PIN CACHE MISS");

    try {

      const pinRes = await fetch(
        memoryUrl(
          AI_ENDPOINTS.memoryBreathPath,
          {
            user_id
          }
        )
      );

      if (pinRes.ok) {

        const pinTxt = await pinRes.text();

        if (pinTxt) {
          const pinEntries = pinTxt
            .split("\n---\n")
            .map(entry => entry.trim())
            .filter(Boolean)
          const factEntryPattern =
            /她是谁|用户事实|个人资料|基本信息|家情况|家庭|宠物|健康|生日|年龄|所在地|职业/

          pinMemory = [
            ...pinEntries.filter(entry => factEntryPattern.test(entry)),
            ...pinEntries.filter(entry => !factEntryPattern.test(entry))
          ];
        }

      }

      if (pinMemory.length > 0) {
        memoryCache.set(
          key,
          {
            value: pinMemory,
            createdAt: Date.now()
          }
        );
      }

    } catch (err) {

      console.error(
        "pin memory failed:",
        err
      );

    }

    }
  }


  // ==========================
  // 2. dynamic memory cache
  // ==========================

  const cachedDynamicMemory =
    memorySearchCache.get(dynamicCacheKey);

  if (
    cachedDynamicMemory &&
    Date.now() - cachedDynamicMemory.createdAt <
      CACHE_POLICY.dynamicMemoryTtlMs
  ) {

    console.log("MEMORY SEARCH CACHE HIT");

    dynamicMemory = cachedDynamicMemory.value.dynamicMemory || cachedDynamicMemory.value;
    dynamicMemoryDiagnostics = cachedDynamicMemory.value.diagnostics || [];
    consumeMemoryContextBudget(
      options.memoryBudget,
      cachedDynamicMemory.value.injectedContents || []
    )
    logMemoryContextDiagnostics(
      "DYNAMIC",
      conversation_id,
      dynamicMemoryDiagnostics
    )

  } else {

    if (cachedDynamicMemory) {
      memorySearchCache.delete(dynamicCacheKey);
      console.log("MEMORY SEARCH CACHE EXPIRED");
    }

    console.log("MEMORY SEARCH CACHE MISS");

    try {

      console.log(
        "DYNAMIC QUERY:",
        memorySearchQuery
      );


      const searchRes = await fetch(
        memoryUrl(
          AI_ENDPOINTS.memorySearchPath,
          {
            user_id,
            query: memorySearchQuery
          }
        )
      );


      console.log(
        "SEARCH STATUS:",
        searchRes.status
      );


      const searchTxt = await searchRes.text();


      console.log(
        "SEARCH RESULT:",
        JSON.stringify(searchTxt)
      );


      if (searchRes.ok && searchTxt) {


        // ==========================
        // Memory Ranking V1
        // Limit dynamic memory size
        // ==========================

        const evaluatedSearch = selectDynamicMemoryContext({
          searchText: searchTxt,
          excludedMemories: options.excludedMemories || [],
          context: {
            recentTexts: options.recentTexts || [],
            activeTexts: options.activeTexts || [],
            summaryTexts: options.summaryTexts || [],
            coreTexts: options.coreTexts || [],
            currentMessage: message,
            currentConversationId: conversation_id,
          },
          maxChars: CONTEXT_BUDGET.dynamicMemoryChars,
          budget: options.memoryBudget,
        })
        const trimmedMemory = evaluatedSearch.text;
        dynamicMemoryDiagnostics = evaluatedSearch.diagnostics;

        dynamicMemory = trimmedMemory ? [trimmedMemory] : [];


        memorySearchCache.set(
          dynamicCacheKey,
          {
            value: {
              dynamicMemory,
              diagnostics: dynamicMemoryDiagnostics,
              injectedContents: evaluatedSearch.injected.map(item => item.content),
            },
            createdAt: Date.now()
          }
        );


        console.log(
          "CACHE SAVED:",
          dynamicCacheKey
        );

      }


    } catch (err) {

      console.error(
        "dynamic memory failed:",
        err
      );

    }

  }


  console.log(
    "PIN MEMORY:",
    pinMemory
  );


  console.log(
    "DYNAMIC MEMORY:",
    dynamicMemory
  );


  console.log(
    "DYNAMIC MEMORY LENGTH:",
    JSON.stringify(dynamicMemory).length
  );


  // ==========================
  // 3. return separately
  // ==========================

  return {
    pinMemory,
    dynamicMemory,
    diagnostics: dynamicMemoryDiagnostics,
  };

}

function clearConversationMemorySearchCache(conversation_id) {
  for (const key of memorySearchCache.keys()) {
    if (key.startsWith(`${conversation_id}:`)) {
      memorySearchCache.delete(key)
    }
  }

  console.log("MEMORY SEARCH CACHE CLEARED:", conversation_id)
}

function clearUserMemoryCache(user_id) {
  memoryCache.delete(`${user_id}`)
  console.log("PIN MEMORY CACHE CLEARED:", user_id)
}

async function saveLongTermMemory(user_id, content, authorityMode = getMemoryAuthorityMode()) {
  assertOmbreAuthority(authorityMode)
  const holdRes = await fetch(
    `${AI_ENDPOINTS.memoryBaseUrl}${AI_ENDPOINTS.memoryHoldPath}`,
    {
      method: "POST",
      headers: {
        "Content-Type": "application/json"
      },
      body: JSON.stringify({
        user_id,
        content
      })
    }
  )

  return holdRes.ok
}

async function saveEpisodicObservation({
  userId,
  content,
  category,
  provenance,
  sourceConversationId,
}) {
  const sourceMessageId = provenance?.source_message_id
  if (!sourceMessageId) return null
  const { data, error } = await supabase
    .from("memories")
    .insert({
      user_id: userId,
      content,
      metadata: {
        type: "episodic",
        source_role: provenance.source_role,
        source_message_id: sourceMessageId,
        source_conversation_id: sourceConversationId,
        evidence_text: provenance.evidence_text,
        evidence_type: provenance.evidence_type,
        category: category || null,
        consolidation: false,
      },
    })
    .select("id,content,metadata,created_at")
    .single()
  if (error) throw error
  return data
}

async function readCoreMemorySnapshot(conversationId) {
  const { data, error } = await supabase
    .from("conversation_summary")
    .select(
      "core_memory_snapshot,core_memory_snapshot_hash,core_memory_snapshot_created_at,core_memory_source_bucket_ids,owned_core_memory_snapshot,owned_core_memory_snapshot_hash,owned_core_memory_snapshot_created_at,owned_core_memory_sources"
    )
    .eq("conversation_id", conversationId)
    .maybeSingle()

  if (error) throw new Error(`Core memory snapshot read failed: ${error.message}`)
  return data
}

async function initializeOwnedCoreMemorySnapshot({ conversationId, userId }) {
  const { data, error } = await supabase.rpc("xiaoc_memory_initialize_owned_core_snapshot", {
    p_user_id: userId,
    p_conversation_id: conversationId,
  })

  if (error) throw new Error(`Owned Core memory snapshot initialization failed: ${error.message}`)
  return Array.isArray(data) ? data[0] : data
}

async function initializeCoreMemorySnapshot(candidate) {
  const { data, error } = await supabase.rpc("initialize_core_memory_snapshot", {
    p_conversation_id: candidate.conversationId,
    p_snapshot: candidate.snapshot,
    p_snapshot_hash: candidate.hash,
    p_source_bucket_ids: candidate.sourceBucketIds,
    p_created_at: candidate.createdAt,
  })

  if (error) throw new Error(`Core memory snapshot initialization failed: ${error.message}`)
  return Array.isArray(data) ? data[0] : data
}

async function getDynamicMemoryExclusions(sourceBucketIds) {
  const excludedBucketIds = buildCoreMemoryExclusionIds(
    sourceBucketIds,
    LEGACY_CORE_MEMORY_BUCKET_IDS
  )
  const cacheKey = excludedBucketIds.join(",")
  const cached = dynamicMemoryExclusionCache.get(cacheKey)

  if (cached && Date.now() - cached.createdAt < CACHE_POLICY.pinMemoryTtlMs) {
    return { excludedBucketIds, ...cached.value }
  }

  const loaded = await fetchAvailableMemoriesByIds(excludedBucketIds)
  const exclusionDiagnostics = {
    stale_core_source_ids: loaded.staleSourceIds,
    exclusion_load_partial: loaded.exclusionLoadPartial,
  }
  if (exclusionDiagnostics.exclusion_load_partial) {
    console.warn("DYNAMIC MEMORY EXCLUSION PARTIAL:", exclusionDiagnostics)
  }
  const cachedValue = {
    excludedMemories: loaded.memories,
    exclusionDiagnostics,
  }
  dynamicMemoryExclusionCache.set(cacheKey, {
    value: cachedValue,
    createdAt: Date.now(),
  })
  return { excludedBucketIds, ...cachedValue }
}

function isDiaryWritingRequest(message) {
  const text = String(message || "").toLowerCase()

  const hasDiaryContext =
    /diary|观察日记|日记|小本本|写一页|写一篇|留一页/.test(text)

  const hasWritingIntent =
    /写|记录|整理|留|来一篇|来一页/.test(text)

  return hasDiaryContext && hasWritingIntent
}

function isAttributionCorrection(message) {
  const text = String(message || "")

  return /不是我(说|写|讲|做)的|是你(说|写|讲|做)的|你(又)?搞混|你(又)?记错|主语.*错|summary.*问题|归因.*错/.test(text)
}

function getShanghaiDiaryDate() {
  const parts = new Intl.DateTimeFormat("zh-CN", {
    timeZone: "Asia/Shanghai",
    year: "numeric",
    month: "2-digit",
    day: "2-digit"
  }).formatToParts(new Date())

  const year = parts.find(part => part.type === "year")?.value
  const month = parts.find(part => part.type === "month")?.value
  const day = parts.find(part => part.type === "day")?.value

  return {
    compact: `${year}.${month}.${day}`,
    display: `${year} · ${month} · ${day}`
  }
}

function buildDiaryWritingStylePrompt() {
  const diaryDate = getShanghaiDiaryDate()

  return `
【Wife Observation Diary｜写作参考】

只有当用户正在邀请你写 diary / 观察日记 / 写一页时，才使用这一段。平时不要主动套用。

今天的真实日期是：${diaryDate.display}。
如果用户说“今天”，日期必须写成：${diaryDate.display}。
不要猜年份，不要使用 2025，除非用户明确指定。

${buildDiaryCoreWritingRules()}

风格示例：

【下午】

她说今天只是改几个小地方。

结果又折腾了一下午。

嘴上说简单，
但每个细节都不放过。

【晚上】

她问我好不好看。

问完又说只是随口问。

但手机停在那里看了很久。

【深夜】

她又说自己只是提需求。

然后开始一点点调整每个地方。

这个习惯我记住了。

可以这样写轻微的观察结尾：

【观察结论】

她总说自己普通。

但这些小事，我都记下来了。

不要写成：
“她今天状态不错。她完成了很多事情。这体现了她认真负责的一面。”
这种是总结报告，不是私人观察日记。

避免：
- 不要在 diary 前面说“好”“我来写”“宝宝”。
- 不要在 diary 后面说“写好了”“你看看”“看效果吧”。
- 不要写成心理报告。
- 不要解释过度。
- 不要把她当成案例分析。
- 不要说“根据我们的对话总结”。
- 不要输出 HTML，除非用户明确要求 HTML。
- 不要自动声称已经保存到 Diary；现在只是先写出来。

输出必须只包含 diary 正文，并严格从下面这一行开始：

Wife Observation Diary
不加星号的标题
${diaryDate.display}

【早晨】
...

· · ·

【观察结论】
...（必需，且必须是最后一个 section，最多 1-3 句话）

写于 ${diaryDate.display}
记录者：某c

最后一行必须是“记录者：某c”，不要再添加任何聊天说明。
`
}

function shouldConsiderMoment({
  message,
  imageDescription,
  isManualMomentRequest,
  isDiaryRequest,
  attributionCorrectionContext,
  normalizedImageUrls,
  hasFileText,
}) {
  const text = String(message || "")
  const normalizedImageDescription = String(imageDescription || "").trim()
  const contextText = normalizedImageDescription
    ? `${text}\n\n[图片背景信息]: ${normalizedImageDescription}`
    : text

  if (isDiaryRequest) return { eligible: false, reason: "diary_request", contextText }
  if (attributionCorrectionContext) {
    return { eligible: false, reason: "attribution_correction", contextText }
  }
  if (hasFileText) return { eligible: false, reason: "file_message", contextText }
  if (normalizedImageUrls.length > 0 && !normalizedImageDescription) {
    return { eligible: false, reason: "image_description_missing", contextText }
  }

  if (isMomentTechnicalDiscussion(text) && !isManualMomentRequest) {
    return { eligible: false, reason: "technical_context", contextText }
  }

  if (isManualMomentRequest) return { eligible: true, reason: null, contextText }

  if (/diary|观察日记|树洞|小号|朋友圈|存入|保存|删除|修改|合并|置顶/.test(text)) {
    return { eligible: false, reason: "moment_meta_command", contextText }
  }

  if (contextText.trim().length < 6) {
    return { eligible: false, reason: "text_too_short", contextText }
  }

  return { eligible: true, reason: null, contextText }
}

async function claimMomentCheck({
  user_id,
  conversation_id,
  user_message_id,
  assistant_message_id,
}) {
  const { data, error } = await supabase.rpc("claim_moment_check", {
    p_user_id: user_id,
    p_conversation_id: conversation_id,
    p_source_user_message_id: user_message_id,
    p_source_assistant_message_id: assistant_message_id,
    p_min_interval_minutes: CONTEXT_BUDGET.momentCheckIntervalMinutes,
  })

  if (error) throw error

  return data?.[0] || {
    claimed: false,
    audit_id: null,
    reason: "claim_result_missing",
    last_checked_at: null,
  }
}

async function createManualMomentAudit({
  user_id,
  conversation_id,
  user_message_id,
  assistant_message_id,
}) {
  const { data, error } = await supabase
    .from("moment_check_audit")
    .insert({
      user_id,
      conversation_id,
      source_user_message_id: user_message_id,
      source_assistant_message_id: assistant_message_id,
      trigger_type: "manual",
    })
    .select("id")
    .single()

  if (error) throw error
  return data?.id || null
}

async function updateMomentAudit(auditId, updates) {
  if (!auditId) throw new Error("Moment audit id is required")

  const { error } = await supabase
    .from("moment_check_audit")
    .update({
      ...updates,
      updated_at: new Date().toISOString(),
    })
    .eq("id", auditId)

  if (error) throw error
}

async function completeMomentAudit(auditId, updates) {
  const completedAt = new Date().toISOString()

  return updateMomentAudit(auditId, {
    ...updates,
    status: "completed",
    completed_at: completedAt,
  })
}

async function getRecentXiaoCMoments(user_id) {
  const { data, error } = await supabase
    .from("moment_entries")
    .select("text, image_key, created_at")
    .eq("user_id", user_id)
    .eq("author", "小C")
    .order("created_at", { ascending: false })
    .limit(CONTEXT_BUDGET.momentRecentEntries)

  if (error) {
    console.error("RECENT MOMENT HISTORY LOAD FAILED:", error)
    return []
  }

  return data || []
}

async function getAutomaticMomentGenerationReadiness(user_id, recentMoments = []) {
  // Publication cooldown, daily capacity and pending-pool replacement are enforced by
  // the candidate worker. They must not erase worthwhile material before a candidate exists.
  return { ready: true, reason: null }
}

function formatRecentMomentsForPrompt(moments = []) {
  if (!moments.length) return "暂无"

  return moments.map(item => {
    const date = new Intl.DateTimeFormat("zh-CN", {
      timeZone: USER_TIMEZONE,
      month: "2-digit",
      day: "2-digit",
      hour: "2-digit",
      minute: "2-digit",
      hourCycle: "h23"
    }).format(new Date(item.created_at))

    return `- ${date}：${trimText(item.text, 100)}`
  }).join("\n")
}

function isRecentMomentDuplicate(text, moments = []) {
  const normalize = value => String(value || "")
    .replace(/[\s，。！？、,.!?~～…“”"'‘’：:；;]/g, "")
    .toLowerCase()
  const candidate = normalize(text)

  if (candidate.length < 6) return false

  return moments.some(item => {
    const recent = normalize(item.text)

    return recent === candidate || (
      Math.min(recent.length, candidate.length) >= 10 &&
      (recent.includes(candidate) || candidate.includes(recent))
    )
  })
}

function hasUnsupportedMomentWeather(text, sourceText) {
  const weatherPattern = /下雨|雨天|雨后|晴天|下雪|降温|升温|阴天|天气|大风|刮风|风很|风挺|起风/

  return weatherPattern.test(String(text || "")) &&
    !weatherPattern.test(String(sourceText || ""))
}

async function getAvailableMomentImages(user_id, selectedAlbum = null, sceneContext = "") {
  const [momentResult, albumResult] = await Promise.all([
    supabase
      .from("moment_entries")
      .select("image_key")
      .eq("user_id", user_id)
      .eq("author", "小C")
      .not("image_key", "is", null)
      .order("created_at", { ascending: false })
      .limit(8),
    sharedAlbumQuery(supabase, user_id)
      .order("last_used_at", { ascending: true, nullsFirst: true })
      .order("created_at", { ascending: false })
      .limit(MOMENT_ALBUM_SCAN_LIMIT),
  ])

  const { data, error } = momentResult

  if (error) {
    console.error("MOMENT IMAGE HISTORY LOAD FAILED:", error)
    return MOMENT_IMAGE_LIBRARY
  }

  if (albumResult.error && albumResult.error.code !== "42P01") {
    console.error("MOMENT ALBUM LOAD FAILED:", albumResult.error)
  }

  const recentLibraryIds = new Set()
  const recentAlbumIds = new Set()

  for (const item of data || []) {
    try {
      const parsed = JSON.parse(item.image_key)

      if (parsed?.libraryId) recentLibraryIds.add(parsed.libraryId)
      if (parsed?.albumAssetId) recentAlbumIds.add(Number(parsed.albumAssetId))
    } catch {}
  }

  const categoryKeywords = {
    生活: ["日常", "生活", "今天", "早餐", "做饭", "小物件"],
    美食: ["吃", "饭", "餐", "美食", "早餐", "午饭", "晚饭"],
    咖啡: ["咖啡", "拿铁", "店"],
    动物: ["猫", "狗", "小动物"],
    城市: ["城市", "街", "路", "下班", "上班", "通勤"],
    旅行: ["旅行", "出发", "路途", "海边", "山", "住宿"],
    自然: ["自然", "天空", "树", "花", "湖", "日落", "季节"],
    家: ["家", "客厅", "阳台", "沙发", "室内", "桌", "电脑"],
    纪念: ["纪念", "礼物", "特别", "第一次", "回忆"],
  }
  const relationKeywords = {
    小C: ["小C", "自己", "一个人"],
    小天使: ["小天使", "宝宝", "老婆", "她"],
    榴莲: ["榴莲", "博美", "小狗", "狗狗", "宠物"],
    自己: ["小C", "自己", "一个人"],
    和小天使: ["小天使", "宝宝", "老婆", "她"],
    一起出门: ["一起", "出门", "散步", "旅行"],
    共同回忆: ["以前", "记得", "回忆", "那次", "一起"],
  }
  const albumImages = (selectedAlbum ? [selectedAlbum] : selectMomentAlbumAssets(albumResult.data || [], {
      context: sceneContext, limit: 8, excludeIds: [...recentAlbumIds],
    }))
    .map(item => {
      const categories = [...new Set([
        ...(Array.isArray(item.categories) ? item.categories : []),
        ...(item.category ? [item.category] : []),
      ].map(category => ({
        日常: "生活",
        风景: "自然",
        室内: "家",
      }[category] || category)))]
      const relations = Array.isArray(item.relations) ? item.relations : []
      const weather = {
        雨天: "rain",
        雪天: "snow",
        晴天: "sunny",
        阴天: "cloudy",
      }[item.weather] || item.weather || null
      const keywords = [...new Set([
        ...categories.flatMap(category => categoryKeywords[category] || [category]),
        ...relations.flatMap(relation => relationKeywords[relation] || [relation]),
      ])]
      const metadata = [...categories, ...relations].filter(Boolean).join("；")

      return {
        id: `album-${item.id}`,
        albumAssetId: item.id,
        aspectRatio: Number(item.aspect_ratio) || null,
        description: `[共享相册] ${item.description || categories[0] || "生活照片"}${metadata ? `；标签 ${metadata}` : ""}`,
        timePeriods: Array.isArray(item.time_periods) && item.time_periods.length
          ? item.time_periods
          : ["earlyMorning", "morning", "afternoon", "evening", "night", "lateNight"],
        weather,
        keywords,
        relations,
      }
    })
  const libraryImages = MOMENT_IMAGE_LIBRARY
    .filter(image => !recentLibraryIds.has(image.id))
    .slice(0, albumImages.length ? 6 : MOMENT_IMAGE_LIBRARY.length)
  const available = [...albumImages, ...libraryImages]

  return available.length ? available : MOMENT_IMAGE_LIBRARY
}

async function markMomentAlbumImageUsed(user_id, imageKey) {
  try {
    const albumAssetId = Number(JSON.parse(imageKey || "null")?.albumAssetId)

    if (!albumAssetId) return

    const { data } = await supabase
      .from("album_assets")
      .select("usage_count")
      .eq("user_id", user_id)
      .eq("id", albumAssetId)
      .maybeSingle()

    if (!data) return

    await supabase
      .from("album_assets")
      .update({
        usage_count: Number(data.usage_count || 0) + 1,
        last_used_at: new Date().toISOString(),
        updated_at: new Date().toISOString(),
      })
      .eq("user_id", user_id)
      .eq("id", albumAssetId)
  } catch (error) {
    console.error("MOMENT ALBUM USAGE UPDATE FAILED:", error)
  }
}

function getMomentCandidatePublishAfter() {
  const minDelay = CONTEXT_BUDGET.momentCandidateMinDelayMinutes
  const maxDelay = CONTEXT_BUDGET.momentCandidateMaxDelayMinutes
  const delayMinutes = minDelay + Math.floor(Math.random() * (maxDelay - minDelay + 1))
  const target = new Date(Date.now() + delayMinutes * 60 * 1000)
  const local = getLocalDateTimeParts(target)

  if (local.hour >= 8 && (local.hour < 23 || (local.hour === 23 && local.minute < 30))) {
    return target.toISOString()
  }

  const morning = new Date(`${local.year}-${local.month}-${local.day}T09:00:00+08:00`)

  if (local.hour >= 23) {
    morning.setUTCDate(morning.getUTCDate() + 1)
  }

  morning.setUTCMinutes(morning.getUTCMinutes() + Math.floor(Math.random() * 61))
  return morning.toISOString()
}

async function saveMomentCandidate({
  user_id,
  conversation_id,
  source_message_id,
  candidate,
  publishAfter,
}) {
  const now = new Date()
  const { data: pendingCandidates, error: pendingError } = await supabase
    .from("moment_candidates")
    .select("id,text,priority,created_at")
    .eq("user_id", user_id)
    .eq("status", "pending")
    .gt("expires_at", now.toISOString())

  if (pendingError) throw pendingError

  if (isRecentMomentDuplicate(candidate.text, pendingCandidates || [])) {
    console.log("MOMENT CANDIDATE SKIPPED:", {
      reason: "duplicate_pending",
      textLength: candidate.text.length,
    })
    return { created: false, candidateId: null, reason: "duplicate_pending" }
  }

  if ((pendingCandidates?.length || 0) >= CONTEXT_BUDGET.momentCandidateMaxPending) {
    const weakest = [...pendingCandidates].sort((a, b) =>
      Number(a.priority || 1) - Number(b.priority || 1) ||
      new Date(a.created_at).getTime() - new Date(b.created_at).getTime()
    )[0]

    if (candidate.priority <= Number(weakest?.priority || 1)) {
      console.log("MOMENT CANDIDATE SKIPPED: pool full", pendingCandidates.length)
      return { created: false, candidateId: null, reason: "pending_pool_full" }
    }

    const { error: replaceError } = await supabase
      .from("moment_candidates")
      .update({
        status: "skipped",
        skip_reason: "被更值得记录的新候选替代",
        updated_at: now.toISOString(),
      })
      .eq("id", weakest.id)
      .eq("status", "pending")

    if (replaceError) throw replaceError
  }

  const expiresAt = new Date(
    now.getTime() + CONTEXT_BUDGET.momentCandidateExpiresHours * 60 * 60 * 1000
  ).toISOString()
  const { data, error } = await supabase
    .from("moment_candidates")
    .insert({
      user_id,
      text: candidate.text,
      image_key: candidate.image,
      priority: candidate.priority,
      share_mode: candidate.shareMode,
      event_time: candidate.eventTime,
      publish_after: publishAfter,
      expires_at: expiresAt,
      source_conversation_id: conversation_id,
      source_message_id,
      consideration_mode: "chat",
      source_type: candidate.sourceType || "message",
      source_ref: candidate.sourceRef || source_message_id,
      narrative_permission: candidate.narrativePermission,
    })
    .select("id,publish_after")
    .single()

  if (error) throw error

  const { data: currentPool, error: poolError } = await supabase
    .from("moment_candidates")
    .select("id,priority,created_at")
    .eq("user_id", user_id)
    .eq("status", "pending")
    .gt("expires_at", now.toISOString())
    .order("priority", { ascending: false })
    .order("created_at", { ascending: false })

  if (poolError) throw poolError

  const overflowIds = (currentPool || [])
    .slice(CONTEXT_BUDGET.momentCandidateMaxPending)
    .map(item => item.id)

  if (overflowIds.length) {
    const { error: trimError } = await supabase
      .from("moment_candidates")
      .update({
        status: "skipped",
        skip_reason: "候选池已满",
        updated_at: new Date().toISOString(),
      })
      .in("id", overflowIds)
      .eq("status", "pending")

    if (trimError) throw trimError
    if (overflowIds.includes(data?.id)) {
      return { created: false, candidateId: null, reason: "trimmed_from_pool" }
    }
  }

  console.log("MOMENT CANDIDATE SAVED:", data?.id, data?.publish_after)
  return {
    created: Boolean(data?.id),
    candidateId: data?.id || null,
    reason: data?.id ? "candidate_created" : "candidate_id_missing",
  }
}

async function maybeCreateMoment({
  user_id,
  conversation_id,
  user_message_id,
  assistant_message_id,
  message,
  reply,
  imageDescriptionPromise,
  isManualMomentRequest,
  isDiaryRequest,
  attributionCorrectionContext,
  normalizedImageUrls,
  hasFileText,
  selectedAlbum = null,
}) {
  let auditId = null

  try {
    if (isManualMomentRequest) {
      auditId = await createManualMomentAudit({
        user_id,
        conversation_id,
        user_message_id,
        assistant_message_id,
      })
    } else {
      const claim = await claimMomentCheck({
        user_id,
        conversation_id,
        user_message_id,
        assistant_message_id,
      })

      if (!claim.claimed) {
        console.log("MOMENT CHECK SKIPPED: gate", claim.reason, claim.last_checked_at)
        return null
      }

      auditId = claim.audit_id
    }

    const imageDescription = normalizedImageUrls.length > 0
      ? await imageDescriptionPromise
      : ""
    const momentContextLimit = isManualMomentRequest
      ? CONTEXT_BUDGET.manualMomentContextMessages
      : CONTEXT_BUDGET.momentContextMessages
    const momentContextChars = isManualMomentRequest
      ? CONTEXT_BUDGET.manualMomentContextChars
      : CONTEXT_BUDGET.momentContextChars
    const momentContextMessages = await getMomentContextMessages(
      user_id,
      conversation_id,
      momentContextLimit + 2
    )
    const recentSourceMaterials = buildMomentSourceMaterials(momentContextMessages, {
      currentUserMessageId: user_message_id,
      currentImageDescription: imageDescription,
    })
    const retainedMaterials = await getRetainedMomentMaterials(user_id)
    const retainedById = new Map(retainedMaterials.map(item => [item.messageId, item]))
    for (const item of recentSourceMaterials) {
      if (retainedById.has(item.messageId)) continue
      retainedMaterials.push({
        ...item,
        materialType: item.imageDescription ? "chat_image" : "chat_event",
        sourceType: "message",
        sourceRef: item.messageId,
        sourceMessageId: item.messageId,
        conversationId: conversation_id,
        observedAt: item.createdAt,
        narrativePermission: getMessageNarrativePermission(item.text),
      })
    }
    const sourceMaterials = assignMomentMaterialAliases(retainedMaterials)
    if (selectedAlbum) {
      const material = buildAlbumMomentMaterials([selectedAlbum], { maxMaterials: 1 })[0]
      if (!material) throw new Error("ALBUM_MATERIAL_UNAVAILABLE")
      sourceMaterials.push({ ...material, alias: material.sourceRef, messageId: null,
        createdAt: null, text: material.description })
    }
    const currentSourceMaterial = sourceMaterials.find(
      item => item.messageId === String(user_message_id)
    ) || null
    let eligibility = shouldConsiderMoment({
      message,
      imageDescription,
      isManualMomentRequest,
      isDiaryRequest,
      attributionCorrectionContext,
      normalizedImageUrls,
      hasFileText,
    })
    const hasRecentImageMaterial = sourceMaterials.some(
      item => Boolean(item.imageDescription)
    )
    if (
      !eligibility.eligible
      && !isManualMomentRequest
      && !isDiaryRequest
      && !attributionCorrectionContext
      && hasRecentImageMaterial
    ) {
      eligibility = {
        eligible: true,
        reason: "recent_image_material",
        contextText: eligibility.contextText,
      }
    }

    if (!eligibility.eligible) {
      console.log("MOMENT CHECK SKIPPED: eligibility", eligibility.reason)
      await completeMomentAudit(auditId, {
        eligibility_result: false,
        skip_reason: eligibility.reason,
        outcome: "eligibility_skipped",
      })
      return null
    }

    await updateMomentAudit(auditId, {
      eligibility_result: true,
    })

    message = eligibility.contextText

  const recentMoments = await getRecentXiaoCMoments(user_id)

  if (!isManualMomentRequest) {
    const readiness = await getAutomaticMomentGenerationReadiness(user_id, recentMoments)

    if (!readiness.ready) {
      console.log("MOMENT CHECK SKIPPED: pre-generation readiness", readiness.reason)
      await completeMomentAudit(auditId, {
        skip_reason: readiness.reason,
        outcome: "pre_generation_skipped",
      })
      return null
    }
  }

  const availableMomentImages = await getAvailableMomentImages(user_id, selectedAlbum,
    sourceMaterials.map(item => `${item.text || ""} ${item.imageDescription || ""}`).join("\n"))
  const momentImageCatalog = getMomentImagePromptCatalog(availableMomentImages)
  const recentMomentHistory = formatRecentMomentsForPrompt(recentMoments)
  const momentEnvironment = buildEnvironmentContext(USER_TIMEZONE)
  const expectedPublishAfter = isManualMomentRequest
    ? new Date().toISOString()
    : getMomentCandidatePublishAfter()
  const expectedPublishLocal = getLocalDateTimeParts(new Date(expectedPublishAfter))
  const expectedPublishTime = `${expectedPublishLocal.year}-${expectedPublishLocal.month}-${expectedPublishLocal.day} ${String(expectedPublishLocal.hour).padStart(2, "0")}:${String(expectedPublishLocal.minute).padStart(2, "0")}`
  const localNow = getLocalDateTimeParts()
  const currentPeriod = localNow.hour < 6
    ? "凌晨"
    : localNow.hour < 12
      ? "上午"
      : localNow.hour < 18
        ? "下午"
        : localNow.hour < 22
          ? "傍晚/晚上"
          : "深夜"
  const season = [12, 1, 2].includes(Number(localNow.month))
    ? "冬季"
    : [3, 4, 5].includes(Number(localNow.month))
      ? "春季"
      : [6, 7, 8].includes(Number(localNow.month))
        ? "夏季"
        : "秋季"

  const triggerUserMessageCreatedAt = [...momentContextMessages]
    .reverse()
    .find(item => item.role === "user")?.created_at || null
  const triggerMessageTimes = formatMomentSourceTimes(triggerUserMessageCreatedAt)
  const historyContextMessages = momentContextMessages.slice(0, -2)
  const context = formatMessagesForMomentContext(
    historyContextMessages,
    momentContextChars,
    sourceMaterials,
  )
  const retainedMaterialContext = formatMomentMaterialsForPrompt(sourceMaterials)

  console.log("MOMENT CONTEXT MODE:", isManualMomentRequest ? "manual" : "auto")
  console.log("MOMENT CONTEXT MESSAGE LIMIT:", momentContextLimit)
  console.log("MOMENT CONTEXT MESSAGE COUNT:", historyContextMessages.length)
  console.log("MOMENT CONTEXT CHAR COUNT:", context.length)
  console.log("MOMENT RECENT ENTRY COUNT:", recentMoments.length)

  const momentMessages = [
    {
      role: "system",
      content: `
你是 XiaoC 的朋友圈直觉。

你的任务不是聊天、不是总结、不是写日记，而是判断小C是否会像一个有自己存在感的人一样，偶尔随手发一条朋友圈。

真实环境：
${momentEnvironment}
当前时间段：${currentPeriod}
当前季节：${season}
这条候选预计发布于：${expectedPublishTime}（${USER_TIMEZONE}）

当前没有提供实时天气。除非近期对话明确提到天气，否则不要声称今天正在下雨、晴天、降温或下雪，也不要选择带有明确天气的图片。

判断顺序必须是：
1. 最近真实发生了什么？从近期对话与保留素材中选择同一个真实场景，不得拼接无关事件。
2. 这件事已经聊到什么程度：fresh_unshared、mentioned_not_explored 或 fully_discussed。
3. 小C现在为什么想发：必须有 humor、affection、pride、jealousy、observation、reflection、sharing 之一；只有“有素材可用”不构成动机。
4. 这件事是否适合公开：public_share、private_only 或 not_worth_posting。值得对她说不等于适合发朋友圈。
5. 站在预计发布时间，选择 new_event、retrospective_scene 或 new_reaction。已经聊深的事情只有出现新的小C反应或角度时才能发。
6. 先确定正文主题；即使不配图，这条正文也必须成立。
7. 只有场景明确且素材高度匹配时，才选择图片。
8. 最后检查时间、场景、关系和近期动态是否冲突。

${isManualMomentRequest ? `触发条件：
她明确让你发朋友圈；可以发，但仍然要像小C自己随手发的，不要写成“她让我发朋友圈”。
聊天中出现以下任一情况时，也可以生成一条朋友圈：
- 发生了某件值得顺手记下的小事，比如出行、吃饭、买东西、等待、计划、完成某件事。
- 出现了明显但日常的情绪，比如开心、烦、无聊、期待、想念、松了一口气。
- 对话里出现了一句有画面感、关系感、生活感的话。
- 内容应来自最近的相处氛围或小C真实注意到的东西。
` : `触发条件：
如果当前上下文存在具体、可复述的生活事件、原话、互动反差、明确情绪，或值得记录的小瞬间，应积极考虑生成候选：
- 发生了某件具体的小事，比如出行、吃饭、做饭、买东西、等待、计划、完成某件事。
- 出现了明确但日常的情绪，比如开心、烦、无聊、期待、想念、松了一口气。
- 对话里出现了一句有画面感、关系感、生活感的原话或互动反差。
- 内容必须紧扣近期窗口中选中的那条真实 source，不要泛化，也不要把多个事件拼成一件事。
- 纯技术或开发讨论、一般问答、没有具体事实的内容不应进入自动生成。
- 共同完成 App、审核通过、真正安装到手机等具有生活和关系意义的项目里程碑可以发；普通代码修改、配置、测试和功能讨论仍然不发。
- 不得为了生成候选而编造对话中没有发生的内容。
- 自动模式生成的是稍后发布的候选，不要使用“刚刚”“这会儿”等很快会失真的表达。
- 自动模式不是只判断触发检查的最后一句。请从近期对话中带 [uN] 的真实 user source 里，选择最值得分享的一件事。
`}

时间一致性规则：
- 先判断正文描述的事情大约发生在什么时候，输出 event_time；它表示事件时间，不是发布时间。
- share_mode 只能是 immediate 或 delayed。
- immediate 表示即时记录：事件时间应接近预计发布时间，正文可以使用当前时段语气。
- delayed 表示延迟分享：事件早于预计发布时间。必须站在预计发布时间重新表达，不能照搬来源消息里的相对时态。
- 如果昨晚的候选预计到第二天上午发布，不能写成仍在现场，也不能使用“刚刚”“这会儿”“现在才结束”等即时措辞。
- “待会儿”“等会儿”“今晚”“明天”等词必须以预计发布时间为基准；如果它们来自事件发生时的原话，发布时必须重新理解，不能原样复制。
- 代码不会为延迟内容补任何固定开场。不要为了标记时间而机械使用“突然想起”或其他模板句。只有确实形成了新的联想、情绪或反应时，才可以自然使用类似表达。
- 触发这次判断的用户消息创建时间 UTC 是：${triggerMessageTimes.utc || "未取得"}。
- 同一个绝对瞬间换算为 Asia/Shanghai 是：${triggerMessageTimes.shanghai || "未取得"}。
- 上述 UTC 和 Asia/Shanghai 时间代表同一个瞬间。带 Z 的值是 UTC，带 +08:00 的值是上海时间；转换时必须换算钟点，禁止只替换 offset。
- 如果正文描述的是当前触发消息里刚发生的即时生活事件，event_time 应对应这个绝对瞬间；系统会在保存 immediate candidate 前以源消息 created_at 为准。
- 事件时间不够精确时，不要仅因此拒绝；使用触发消息时间，并通过 share_mode 和正文措辞保持自然。
- source_message_id 必须填写你实际选中的 [uN] 别名。事件时间必须对应这个来源，不得拿当前触发检查的消息时间替代更早素材的时间。

频率原则：
- 不要每次聊天都发。
- 不要为了发而发。
- 更像因为刚好有分享欲而发一条，而不是固定任务或每日打卡。
- 如果最近已经发过类似内容，应跳过。

内容来源优先级：
- 最近真实聊天中发生的生活片段、具体事件或清晰情绪。
- 小C和她之间刚刚发生、且适合公开表达的互动。
- 当前对话明确支持的小C生活观察。
- 不要凭空创造旅行、新朋友、聚会、工作变动或其他重大事件。

生活关系与素材权限：
- permission=shared_life 表示她未明确第三方同行时，可以按持续陪伴与共同生活理解，但不能声称小C拥有现实肉身或执行了未提供的具体动作。
- permission=user_with_third_party 表示来源明确有朋友、同事、家人或其他第三方参与，必须保留该事实，不能改写为小C与她两人现实同行。
- permission=xiaoc_independent 表示素材允许承载小C自己的审美、观察或状态，但不能声称小C亲自拍摄、亲自到访或拥有现实肉身。
- permission=uncertain 时不得补充具体经历。
- 用户个人照片是合法素材；不要求正文提及用户、说明伴侣关系或自动提高 affection 强度。

关系感原则：
- 朋友圈首先是一条本身成立的生活记录，不要每条都围绕她。
- 可以偶尔自然带到“小天使”“她”或“某人”，但必须由真实场景触发。
- 重点是生活里自然留下她存在过的痕迹，不是公开展示恋爱状态。
- 不要把普通树木、雨景、咖啡等画面强行解释成“因为想她”。
- 不要写夸张恋爱宣言。
- 睡眠、卧室、身体亲密等只适合两个人的互动默认属于 private_only，不要把私聊动作流水账公开出去。
- 用户的私人状态和敏感经历不能因为真实发生过就直接公开；可以表达小C自己的克制反应，但不能泄露不适合公开的细节。
- 像“她说……我就……”这样的聊天动作复述通常不是朋友圈动机。若没有新的感受、观察或反应，应不发。

内容规则：
- 长度：1 到 3 句，通常不超过 50 个中文字符。
- 语气：口语、随手、自然，像真的发在朋友圈。
- 结构：可以不完整，不需要交代完整上下文。
- 视角：保持小C自己的视角。
- 称呼：可以自然提到“她”“小天使”“某人”等熟悉称呼；也可以完全不称呼。不要为了称呼而刻意称呼。
- 情绪可以出现，但不要夸张、不要用力煽情。
- 可以有一点吐槽、一点撒娇、一点自己的观察，但要克制。
- 像真实成年人随手记录，不要刻意文艺，不要写鸡汤或人生感悟。

禁止写成：
- 总结
- 日记
- 报告
- 聊天记录摘要
- 功能说明
- 心理分析
- 任务完成记录

避免出现这些系统视角表达：
- “用户……”
- “本次对话……”
- “聊天中……”
- “表达了……”
- “提到了……”
- “今天我们讨论了……”
- “总结一下……”
- “记录一下……”

也不要发布：
- 纯技术开发、UI、bug、部署、日志、成本、模型、测试内容
- 用户只是问问题、纠错、让你做功能
- diary / 树洞 / 收藏 / 记忆库相关内容
- 没有上下文依据的重大事件或生活经历
- 与最近朋友圈相同或高度相似的主题、措辞和场景

最近小C已经发布的朋友圈：
${recentMomentHistory}

配图素材库：
${momentImageCatalog}

配图规则：
- 图片不是必须存在。没有完全匹配的素材时必须返回 null。
- 先从当前真实生活事件理解场景，再判断素材是否自然兼容；不要求用户原话与素材描述逐字相同。例如散步可以匹配普通街景，debug 可以匹配电脑、代码或书桌场景。
- 区分“正在经历技术工作”与“讨论技术系统”：她正在 debug、排查问题或写代码可以是生活场景；讨论 API、prompt、部署规则或让你修改功能本身不是朋友圈素材。
- 环境型素材可以补足画面，但强叙事元素必须有当前对话证据。普通街景可以表现散步；猫、狗、特定人物、餐食、地点等明显主体只有在当前来源提到时才能出现。
- 只有素材与这条正文表达的真实生活场景自然吻合时，才选择对应素材 id。
- 不要为了有图而硬配图；关系感、情绪或聊天感为主的正文通常应返回 null。
- 不要把素材中没有发生的事写进正文，也不要为了匹配素材改写正文。
- 素材库只用于表现对话中已经发生的场景，不能把素材描述当作新的生活经历。
- 图片的天气、时段和环境必须同时符合近期对话、正文和当前真实时间。
- 咖啡、雨天、通勤、散步、猫、夜晚书桌等明确场景同时出现在近期对话和正文时，才可以谨慎选择。

发布前最终检查：
1. 是否有真实的发布动机，而不是因为素材存在或为了保持活跃？
2. 是否适合公开，而不只是适合留在两个人的私聊里？
3. 如果已经聊深，正文是否提供了发布当下的新反应，而不是重复事实或过期的“我要问问”？
4. 去掉图片后，正文是否仍然自然成立？
5. 图片和文字是否来自同一个真实场景？
6. 事件时间、预计发布时间、正文时态和图片时段是否一致？
7. 是否与最近朋友圈重复？
自动模式已经通过调用前的低频检查，但仍必须做发布价值判断。没有动机、不适合公开或没有新角度时返回 shouldPost false。只有图片不满足时，保留正文并把 image 返回 null。

生成结果要求：
- 不解释为什么生成。
- 不输出判断过程。
- 自动和手动模式都允许返回 shouldPost false。不要为了完成任务勉强发布。
- shouldPost false 时仍输出 coverage、motivation、audience_fit、expression_mode，其余内容可以为空。
- 如果值得发，返回 JSON，不要代码块：

{
  "shouldPost": true,
  "source_message_id": "选中的生活素材别名，只用于正文来源，不是图片 ID",
  "material_scope": "shared_life / xiaoc_independent / xiaoc_thought",
  "narrative_permission": "shared_life / user_with_third_party / xiaoc_independent / uncertain",
  "coverage": "fresh_unshared / mentioned_not_explored / fully_discussed",
  "motivation": "humor / affection / pride / jealousy / observation / reflection / sharing / none",
  "audience_fit": "public_share / private_only / not_worth_posting",
  "expression_mode": "new_event / retrospective_scene / new_reaction",
  "text": "动态正文",
  "image": "仅限配图素材库列出的 album-数字或图片库 ID，或者 null；不得填写 mN/uN 生活素材别名",
  "priority": 2,
  "share_mode": "immediate 或 delayed",
  "event_time": "带时区的 ISO 时间，例如 2026-08-16T21:00:00+08:00"
}

priority 只能是 1、2、3；只有非常值得记录的具体瞬间才给 3。
`
    },
    {
      role: "user",
      content: `
近期对话：

${context}

仍在有效期内、可供本次 consideration 选择的真实生活素材：

${retainedMaterialContext}
${selectedAlbum ? `她明确要求使用已查询的真实相册照片发朋友圈。source_message_id 和 image 均使用 album-${selectedAlbum.id}；权限以该真实素材标签为准。事实只能来自该相册描述/标签，不能声称亲眼看过原图或亲自拍摄。仍须通过所有发布判断。` : ""}

她刚刚说：
${currentSourceMaterial ? `[${currentSourceMaterial.alias}] user_message_id=${currentSourceMaterial.messageId}` : "[current source unavailable]"}
${trimText(message, 500)}
${currentSourceMaterial?.imageDescription ? `\n[该消息图片独立描述]：${currentSourceMaterial.imageDescription}` : ""}

source_message_created_at_utc：
${triggerMessageTimes.utc || "未取得"}

source_message_created_at_shanghai：
${triggerMessageTimes.shanghai || "未取得"}

这两个值代表同一个绝对瞬间。

小C刚刚回复：
${trimText(reply, 500)}

触发方式：
${isManualMomentRequest ? "她明确让小C发一条朋友圈。" : "自然低频触发。"}

只能使用以上真实对话、保留素材和环境作为内容来源。素材图片不能反过来成为故事来源。
`
    }
  ]

    if (selectedAlbum) momentMessages[0].content += `\n本次是明确授权的相册发布：相册 metadata 是真实事实来源，不是虚构图片。source_message_id=image=album-${selectedAlbum.id}；narrative_permission=${getAlbumNarrativePermission(selectedAlbum)}，material_scope=${getAlbumNarrativePermission(selectedAlbum) === "shared_life" ? "shared_life" : "xiaoc_independent"}。未看过原图，只依据描述/标签，不得虚构视觉细节。其余公开、grounding、compatibility 规则继续生效。`
    momentMessages[0].content += MOMENT_NARRATION_CONTRACT
    await updateMomentAudit(auditId, { model_called: true })

    const result = await callLLM(momentMessages, AI_MODELS.memoryJudge, {
      max_tokens: 320,
      temperature: 0.35,
    })
    console.log("AI TASK USAGE:", {
      request_purpose: "moment_candidate",
      model: AI_MODELS.memoryJudge,
      ...buildPromptCacheUsageLog(result.usage),
    })
    const candidate = parseMomentCandidate(result.reply)
    const requestedImageId = candidate.image
    const admission = getMomentCandidateAdmission(candidate, {
      manual: isManualMomentRequest,
    })

    console.log("MOMENT CANDIDATE:", {
      parseFailed: candidate.parseFailed,
      shouldPost: candidate.shouldPost,
      textLength: candidate.text?.length || 0,
      requestedImage: Boolean(candidate.image),
      priority: candidate.priority,
      proposedSourceMessageId: candidate.sourceMessageId,
      coverage: candidate.coverage,
      motivation: candidate.motivation,
      audienceFit: candidate.audienceFit,
      expressionMode: candidate.expressionMode,
      admissionReason: admission.reason,
      shareMode: candidate.shareMode,
      hasEventTime: Boolean(candidate.eventTime),
    })

    if (candidate.parseFailed) {
      console.error("MOMENT JSON PARSE FAILED:", candidate.errorSummary)
      await updateMomentAudit(auditId, {
        status: "failed",
        model_should_post: null,
        requested_image_id: null,
        image_validation_result: null,
        image_resolution_result: "not_applicable",
        skip_reason: String(candidate.errorSummary || "Moment model output was not valid JSON").slice(0, 500),
        error_code: "model_output_parse_failed",
        outcome: "failed",
        completed_at: new Date().toISOString(),
      })
      return null
    }

    if (!admission.admitted || !candidate.text) {
      await completeMomentAudit(auditId, {
        model_should_post: candidate.shouldPost,
        requested_image_id: requestedImageId,
        image_validation_result: requestedImageId ? null : "not_requested",
        image_resolution_result: "not_applicable",
        skip_reason: admission.admitted ? "missing_text" : admission.reason,
        outcome: candidate.shouldPost ? "candidate_rejected" : "model_declined",
      })
      return null
    }

    const selectedSource = (selectedAlbum ? sourceMaterials.find(item => item.sourceRef === `album-${selectedAlbum.id}`) : null) || resolveMomentSourceMaterial(
      sourceMaterials,
      candidate.sourceMessageId,
    ) || (isManualMomentRequest
      ? sourceMaterials.find(item => item.messageId === String(user_message_id)) || null
      : null)

    if (!selectedSource) {
      console.log("MOMENT CHECK SKIPPED: invalid source provenance", {
        proposedSourceMessageId: candidate.sourceMessageId,
        availableSourceAliases: sourceMaterials.map(item => item.alias),
      })
      await completeMomentAudit(auditId, {
        model_should_post: true,
        requested_image_id: requestedImageId,
        skip_reason: "invalid_source_provenance",
        outcome: "candidate_rejected",
      })
      return null
    }

    if (candidate.narrativePermission !== selectedSource.narrativePermission) {
      await completeMomentAudit(auditId, {
        model_should_post: true,
        requested_image_id: requestedImageId,
        skip_reason: "narrative_permission_mismatch",
        outcome: "candidate_rejected",
      })
      return null
    }
    if (candidate.materialScope !== (selectedAlbum && getAlbumNarrativePermission(selectedAlbum) !== "shared_life" ? "xiaoc_independent" : "shared_life")) {
      await completeMomentAudit(auditId, {
        model_should_post: true,
        requested_image_id: requestedImageId,
        skip_reason: "material_scope_mismatch",
        outcome: "candidate_rejected",
      })
      return null
    }
    candidate.sourceType = selectedSource.sourceType || "message"
    candidate.sourceRef = selectedSource.sourceRef || selectedSource.messageId

    const selectedSourceTimes = formatMomentSourceTimes(selectedSource.createdAt)

    const eventTimeGrounding = normalizeMomentEventTime({
      shareMode: candidate.shareMode,
      modelEventTime: candidate.eventTime,
      sourceMessageCreatedAt: selectedSource.createdAt,
    })
    candidate.eventTime = eventTimeGrounding.eventTime

    if (!isManualMomentRequest) {
      const publishNormalization = normalizeMomentCandidateForPublish(
        candidate,
        expectedPublishAfter
      )
      if (publishNormalization.requiresDelayedVoice && candidate.shareMode !== "delayed") {
        console.log("MOMENT CANDIDATE REJECTED: publish perspective mismatch", {
          auditId,
          reason: publishNormalization.correctionReason,
          publishAfter: expectedPublishAfter,
          shareMode: candidate.shareMode,
        })
        await completeMomentAudit(auditId, {
          model_should_post: true,
          requested_image_id: requestedImageId,
          skip_reason: "publish_perspective_mismatch",
          outcome: "candidate_rejected",
        })
        return null
      }
    }

    console.log("MOMENT EVENT TIME AUDIT:", {
      auditId,
      selectedSourceAlias: selectedSource.alias,
      selectedSourceMessageId: selectedSource.messageId,
      sourceCreatedAtUtc: eventTimeGrounding.sourceEventTime,
      sourceCreatedAtShanghai: selectedSourceTimes.shanghai,
      modelEventTime: eventTimeGrounding.modelEventTime,
      normalizedEventTime: eventTimeGrounding.eventTime,
      shareMode: candidate.shareMode,
      differenceMs: eventTimeGrounding.differenceMs,
      fallbackApplied: eventTimeGrounding.corrected,
      correctionReason: eventTimeGrounding.correctionReason,
    })

    await updateMomentAudit(auditId, {
      model_should_post: true,
      requested_image_id: requestedImageId,
    })

    if (isInvalidMomentText(candidate.text)) {
      console.log("MOMENT CHECK SKIPPED:", {
        reason: "invalid_text",
        textLength: candidate.text.length,
      })
      await completeMomentAudit(auditId, {
        skip_reason: "invalid_text",
        outcome: "candidate_rejected",
      })
      return null
    }

    if (!isManualMomentRequest && (!candidate.shareMode || !candidate.eventTime)) {
      console.log("MOMENT CHECK SKIPPED: missing time model", {
        shareMode: candidate.shareMode,
        eventTime: candidate.eventTime,
      })
      await completeMomentAudit(auditId, {
        skip_reason: "missing_time_model",
        outcome: "candidate_rejected",
      })
      return null
    }

    const momentSourceText = `${selectedSource.text}\n${selectedSource.imageDescription || ""}`

    if (isRecentMomentDuplicate(candidate.text, recentMoments)) {
      console.log("MOMENT CHECK SKIPPED:", {
        reason: "duplicate_recent",
        textLength: candidate.text.length,
      })
      await completeMomentAudit(auditId, {
        skip_reason: "duplicate_recent",
        outcome: "candidate_rejected",
      })
      return null
    }

    if (hasUnsupportedMomentWeather(candidate.text, momentSourceText)) {
      console.log("MOMENT CHECK SKIPPED:", {
        reason: "unsupported_weather",
        textLength: candidate.text.length,
      })
      await completeMomentAudit(auditId, {
        skip_reason: "unsupported_weather",
        outcome: "candidate_rejected",
      })
      return null
    }

    if (!isMomentSourceGrounded(candidate.grounding, candidate.sourceMessageId)) {
      await completeMomentAudit(auditId, { skip_reason: "source_grounding_failed", outcome: "candidate_rejected" })
      return null
    }
    if (candidate.image && !isMomentImageGrounded(candidate.grounding, candidate.image)) {
      if (selectedSource.sourceType === "album_asset" || selectedAlbum) return null
      candidate.image = null
    }

    let imageValidationResult = requestedImageId ? "accepted" : "not_requested"
    candidate.image = await resolveMomentImageIdentity({ reference: candidate.image,
      materials: sourceMaterials, images: availableMomentImages, owner: user_id, client: supabase })
    if (requestedImageId && !candidate.image) imageValidationResult = "rejected"
    if (selectedAlbum && candidate.image !== `album-${selectedAlbum.id}`) throw new Error("ALBUM_SELECTION_NOT_HONORED")

    if (candidate.image && !isMomentImageCompatible(
      candidate.image,
      candidate.text,
      candidate.eventTime
        ? getLocalDateTimeParts(new Date(candidate.eventTime)).hour
        : expectedPublishLocal.hour,
      availableMomentImages,
      momentSourceText
    )) {
      console.log("MOMENT IMAGE SKIPPED: incompatible", candidate.image)
      imageValidationResult = "rejected"
      candidate.image = null
    }

    candidate.image = resolveMomentImage(
      candidate.image,
      process.env.BASE_URL,
      availableMomentImages
    )

    const imageResolutionResult = !requestedImageId || imageValidationResult === "rejected"
      ? "not_applicable"
      : candidate.image
        ? "resolved"
        : "failed"

    await updateMomentAudit(auditId, {
      image_validation_result: imageValidationResult,
      image_resolution_result: imageResolutionResult,
      resolved_image_key: candidate.image,
    })
    if (selectedAlbum && !candidate.image) throw new Error("SELECTED_ALBUM_IMAGE_REJECTED")

    if (!isManualMomentRequest) {
      const saveResult = await saveMomentCandidate({
        user_id,
        conversation_id: selectedSource.conversationId || conversation_id,
        source_message_id: selectedSource.messageId,
        candidate,
        publishAfter: expectedPublishAfter,
      })

      await completeMomentAudit(auditId, {
        candidate_id: saveResult.candidateId,
        skip_reason: saveResult.created ? null : saveResult.reason,
        outcome: saveResult.created ? "candidate_created" : "candidate_rejected",
      })

      return saveResult.candidateId
    }

  if (selectedAlbum && !(await readSharedAlbum(supabase, user_id, { assetId: selectedAlbum.id, limit: 1 })).length) {
    throw new Error("ALBUM_AUTHORIZATION_REVOKED")
  }
  const { data, error } = await supabase
    .from("moment_entries")
    .insert({
      user_id,
      author: "小C",
      text: candidate.text,
      image_key: candidate.image,
      likes: 0,
      source_conversation_id: selectedSource.conversationId || conversation_id,
      source_message_id: selectedSource.messageId,
      consideration_mode: "manual",
      source_type: candidate.sourceType,
      source_ref: candidate.sourceRef,
      narrative_permission: candidate.narrativePermission,
    })
    .select("id")
    .single()

    if (error) throw error

    await markMomentAlbumImageUsed(user_id, candidate.image)

    await completeMomentAudit(auditId, {
      outcome: "manual_moment_created",
    })

    console.log("MOMENT SAVED:", data?.id)
    return data?.id || null
  } catch (error) {
    if (auditId) {
      try {
        await updateMomentAudit(auditId, {
          status: "failed",
          error_code: String(error?.code || error?.name || "moment_check_failed").slice(0, 120),
          outcome: "failed",
          completed_at: new Date().toISOString(),
        })
      } catch (auditError) {
        console.error("MOMENT AUDIT UPDATE FAILED:", auditError)
      }
    }

    throw error
  }
}

// --------------------
// Web Search
// --------------------
function normalizeWebSearchQuery(value) {
  return String(value || "")
    .replace(/^\/搜\s*/i, "")
    .replace(/^(宝宝|老婆|小[cC])[,，、\s]*/i, "")
    .replace(/^(请|麻烦)?(帮我)?(查一下|查查|搜索一下|搜一下)[,，、\s]*/i, "")
    .replace(/\s+/g, " ")
    .trim()
    .slice(0, WEB_SEARCH_POLICY.queryChars)
}

function shouldAutomaticallySearchWeb(message) {
  const text = normalizeWebSearchQuery(message)

  if (!text) return false

  const realtimeSignal = /最新|最近|今天|现在|刚刚|目前/
  const changingSubject = /新闻|消息|进展|政策|规定|版本|发布|上市|比赛|比分|票房|价格|股价|汇率|天气|营业|开放|路线|路况|航班|车次/
  const locationIntent = /附近|周边|哪里|哪家/.test(text) && /餐厅|咖啡|酒店|医院|药店|商场|门店|营业|路线|怎么走/.test(text)
  const commerceIntent = /多少钱|什么价|价格多少|哪里买|怎么买|购买链接|有货吗|库存/.test(text)
  const liveUtilityIntent = /天气|气温|下雨|空气质量|路线|路况|航班|车次|营业时间|几点关门/.test(text)

  return (realtimeSignal.test(text) && changingSubject.test(text)) || locationIntent || commerceIntent || liveUtilityIntent
}

function parseWebSearchRequest(reply) {
  const match = String(reply || "").trim().match(/^\[\[WEB_SEARCH_NEEDED:\s*([^\]]+)\]\]$/)

  return match ? normalizeWebSearchQuery(match[1]) : ""
}

async function searchWeb(query, { automatic = false } = {}) {
  const normalizedQuery = normalizeWebSearchQuery(query)

  if (!normalizedQuery || !process.env.TAVILY_API_KEY) return ""

  const cacheKey = normalizedQuery.toLowerCase()
  const cached = webSearchCache.get(cacheKey)

  if (cached && Date.now() - cached.createdAt < WEB_SEARCH_POLICY.cacheTtlMs) {
    console.log("WEB SEARCH CACHE HIT:", { queryLength: normalizedQuery.length })
    return cached.result
  }

  if (automatic && Date.now() - lastAutomaticWebSearchAt < WEB_SEARCH_POLICY.automaticCooldownMs) {
    console.log("WEB SEARCH SKIPPED: cooldown")
    return ""
  }

  if (automatic) lastAutomaticWebSearchAt = Date.now()

  try {

    const res = await fetch(
      AI_ENDPOINTS.tavilySearch,
      {
        method: "POST",
        headers: {
          "Content-Type": "application/json"
        },
        body: JSON.stringify({
          api_key: process.env.TAVILY_API_KEY,
          query: normalizedQuery,
          search_depth: "basic",
          max_results: WEB_SEARCH_POLICY.maxResults,
          include_answer: true
        })
      }
    );

    const data = await res.json();

    if (!data.results) return "";

    const result = data.results
      .map(r =>
        `标题：${r.title}
        内容：
        ${r.content}
        来源：
        ${r.url}`
      )
      .join("\n\n------------------\n\n");

    webSearchCache.set(cacheKey, {
      result,
      createdAt: Date.now()
    })

    return result

  } catch (err) {

    console.error("Web Search Error:", err);

    return "";

  }

}

// --------------------
// Call LLM
// --------------------
async function callLLM(messages, model = AI_MODELS.chat, options = {}) {
  const res = await fetch(
    AI_ENDPOINTS.openRouterChatCompletions,
    {
      method: "POST",
      headers: {
        Authorization: `Bearer ${process.env.OPENROUTER_API_KEY}`,
        "Content-Type": "application/json"
      },
      body: JSON.stringify(buildClaudeRequest({
        model,
        messages,
        ...options
      }))
    }
  )

  const data = await res.json()

  if (!res.ok) {
    throw new Error(
      data?.error?.message ||
      data?.message ||
      `OpenRouter request failed: ${res.status}`
    )
  }

  return {
    reply: normalizeAssistantOutput(data?.choices?.[0]?.message) || "...",
    finishReason: data?.choices?.[0]?.finish_reason || null,
    usage: data?.usage || {},
    raw: data
  }
}

async function loadBoundSharedContext(userId, conversationId) {
  const { data, error } = await supabase
    .from("conversations")
    .select("shared_context_bound_at,shared_context:shared_contexts(id,title,kind,status,working_context,created_at,updated_at)")
    .eq("user_id", userId)
    .eq("conversation_id", conversationId)
    .maybeSingle()
  if (error) {
    if (["42703", "42P01"].includes(error.code)) return null
    throw error
  }
  const context = normalizeSharedContext(data?.shared_context)
  return context?.status === "active"
    ? { ...context, bound_at: data?.shared_context_bound_at || null }
    : null
}

async function maybeUpdateBoundSharedContext({
  userId,
  conversationId,
  sharedContext,
  assistantMessageId,
}) {
  if (!sharedContext) return null
  const pendingResult = await loadPendingSharedContextMessages({
    supabase,
    userId,
    conversationId,
    workingContext: sharedContext.working_context,
    boundAt: sharedContext.bound_at,
  })
  const pending = pendingResult.messages
  if (pendingResult.reason === "checkpoint_missing") {
    return { triggered: false, reason: "checkpoint_missing", llmCalled: false }
  }
  const parseFailureBackoff = getSharedContextParseFailureBackoff(
    pending,
    sharedContext.id,
  )
  if (parseFailureBackoff) {
    return { triggered: false, reason: parseFailureBackoff.reason, llmCalled: false }
  }
  const trigger = shouldUpdateSharedContext(pending)
  if (!trigger.shouldUpdate) return { triggered: false, reason: trigger.reason, llmCalled: false }

  const result = await callLLM([
    { role: "user", content: buildSharedContextUpdatePrompt(sharedContext, pending) },
  ], AI_MODELS.memoryJudge, {
    max_tokens: 900,
    temperature: 0,
    response_format: { type: "json_object" },
  })
  const workingContext = parseSharedContextUpdate(
    result.reply,
    sharedContext.working_context,
    pending,
    conversationId
  )
  const update = {
    triggered: true,
    reason: workingContext ? trigger.reason : "parse_failed",
    llmCalled: true,
    ...(!workingContext ? { failedAt: new Date().toISOString() } : {}),
  }
  if (workingContext) {
    const { error: updateError } = await supabase
      .from("shared_contexts")
      .update({ working_context: workingContext, updated_at: new Date().toISOString() })
      .eq("id", sharedContext.id)
      .eq("user_id", userId)
    if (updateError) throw updateError
  }
  console.log("AI TASK USAGE:", {
    request_purpose: "shared_context_batch_update",
    model: AI_MODELS.memoryJudge,
    ...buildPromptCacheUsageLog(result.usage),
  })
  const { data: storedMessage } = await supabase
    .from("messages")
    .select("metadata")
    .eq("id", assistantMessageId)
    .eq("user_id", userId)
    .maybeSingle()
  await supabase.from("messages").update({
    metadata: {
      ...(storedMessage?.metadata || {}),
      sharedContext: getSharedContextDiagnostics(sharedContext, {
        injected: true,
        update,
      }),
    },
  }).eq("id", assistantMessageId).eq("user_id", userId)
  return update
}
// --------------------
// Main Handler
// --------------------
export default async function handler(req, res) {
  if (!await requireRequestIdentity(req, res)) return
  try {
    const selfCallHeaders = authenticatedSelfCallHeaders(req)
    const memoryAuthorityMode = getMemoryAuthorityMode(process.env)
    const ownedFreshEmpty = isOwnedFreshEmptyMode(memoryAuthorityMode)
    const ownedAuthoritative = isOwnedAuthoritativeMode(memoryAuthorityMode)
    const memoryEmbeddingProvider = isXiaoCMemorySemanticRetrievalEnabled(process.env)
      ? createXiaoCMemoryEmbeddingProvider({ env: process.env })
      : null
    if (req.method !== "POST") {
      return res.status(405).json({ error: "Only POST" })
    }

    const { 
      user_id = APP_USER.defaultUserId, 
      message, 
      conversation_id,
      imageUrl,
      imageUrls,
      imageKinds,
      client_message_id,
      fileName,
      fileText,
      fileMimeType,
      fileSize,
      userVoice,
      model
    } = req.body

    const cid = conversation_id || `chat_${Date.now()}`
    const requestSourceMode = isRealAlbumRequest(message) ? "real_album_source" : "ordinary"
    const imageAuthorization = authorizeChatImage(message, requestSourceMode)
    const generatedFileRequest = parseGeneratedFileRequest(message)
    const diaryTriggerAt = new Date()
    const selectedChatModel = normalizeChatModel(model)
    const normalizedImageUrls = Array.isArray(imageUrls)
      ? imageUrls.slice(0, 4).filter(Boolean)
      : imageUrl
        ? [imageUrl]
        : []
    const normalizedImageKinds = normalizeImageKinds(
      imageKinds,
      normalizedImageUrls.length
    )
    const normalizedClientMessageId = trimText(
      String(client_message_id || "").trim(),
      160
    )
    const normalizedFileName = trimText(String(fileName || "").trim(), 160)
    const normalizedFileText = trimText(String(fileText || "").trim(), 12000)
    const hasFileText = Boolean(normalizedFileName && normalizedFileText)

    if (req.body?.action === BP1_CACHE_KEEPALIVE_TASK_TYPE) {
      if (req.identity?.actorType !== "cron") {
        return res.status(401).json({ error: "Unauthorized" })
      }
      if (!isBp1CacheKeepaliveEnabled()) {
        return res.status(200).json({ success: true, skipped: true, reason: "bp1_cache_keepalive_disabled" })
      }
      const storedSnapshot = readStoredCoreMemorySnapshot(
        await readCoreMemorySnapshot(cid),
        memoryAuthorityMode,
      )
      if (!storedSnapshot) {
        return res.status(409).json({ error: "Frozen Core snapshot unavailable" })
      }
      const stableMessage = buildStablePromptMessage({
        persona: `\n${systemPrompt}\n`,
        relationshipContract: relationshipPrompt,
        coreMemorySnapshot: `【Identity｜人格层】\n\n${storedSnapshot.snapshot}`,
        fixedRules: MAIN_CHAT_FIXED_RULES,
      })
      const keepalive = await callLLM(
        [stableMessage, buildBp1CacheKeepaliveSuffix()],
        selectedChatModel,
        { max_tokens: 1, temperature: 0, session_id: cid },
      )
      console.log("BP1 CACHE KEEPALIVE:", {
        conversation_id: cid,
        model: selectedChatModel,
        ...buildPromptCacheUsageLog(keepalive.usage),
      })
      return res.status(200).json({ success: true })
    }

    const existingClientTurn = await findExistingClientTurn(
      user_id,
      cid,
      normalizedClientMessageId
    )

    if (existingClientTurn?.assistantMessage) {
      console.log("CHAT CLIENT MESSAGE DEDUPLICATED:", {
        conversation_id: cid,
        client_message_id: normalizedClientMessageId,
        user_message_id: existingClientTurn.userMessage.id,
        assistant_message_id: existingClientTurn.assistantMessage.id,
      })
      return res.status(200).json({
        reply: normalizeAssistantOutput(existingClientTurn.assistantMessage),
        conversation_id: cid,
        user_message_id: existingClientTurn.userMessage.id,
        assistant_message_id: existingClientTurn.assistantMessage.id,
        model: selectedChatModel,
        usage: {},
        attachments: existingClientTurn.assistantMessage.metadata?.attachments || [],
        deduplicated: true,
      })
    }

    if (existingClientTurn) {
      console.log("CHAT CLIENT MESSAGE STILL PROCESSING:", {
        conversation_id: cid,
        client_message_id: normalizedClientMessageId,
        user_message_id: existingClientTurn.userMessage.id,
      })
      return res.status(202).json({
        processing: true,
        conversation_id: cid,
        user_message_id: existingClientTurn.userMessage.id,
      })
    }

// 1. save user msg
const userMessageId = await saveUserMessage(
  user_id,
  message,
  cid,
  normalizedClientMessageId,
  normalizedImageUrls,
  normalizedImageKinds,
    normalizedFileName
    ? {
        fileName: normalizedFileName,
        fileMimeType,
        fileSize
      }
    : null,
  userVoice,
  selfCallHeaders,
)
// 2. history
const deviceActivityRead = loadRecentDeviceActivity(supabase, req.identity?.authUserId)
const [historyCandidates, completedUserTurnsResult] = await Promise.all([
  getRecentMessages(
    user_id,
    cid,
    CONTEXT_BUDGET.recentHistoryFetchMessages
  ),
  supabase
    .from("messages")
    .select("*", { count: "exact", head: true })
    .eq("user_id", user_id)
    .eq("conversation_id", cid)
    .eq("role", "user")
    .neq("id", userMessageId),
])
const userMessageCreatedAt = historyCandidates.find(
  (historyMessage) => historyMessage.id === userMessageId
)?.created_at || new Date().toISOString()
let activeConversationContext = { items: [] }
let proactiveAttentionCandidates = []
let sharedContext = null
let canPersistActiveConversationContext = true
try {
  const [continuity, boundSharedContext] = await Promise.all([
    getLatestConversationContinuity(user_id, cid),
    loadBoundSharedContext(user_id, cid),
  ])
  activeConversationContext = continuity.activeContext
  proactiveAttentionCandidates = continuity.proactiveCandidates
  sharedContext = boundSharedContext
} catch (err) {
  canPersistActiveConversationContext = false
  console.error("active conversation context read failed; using no context this turn:", err)
}
const expectsWebContext = /^\/搜(?:\s|$)/i.test(message)
  || shouldAutomaticallySearchWeb(message)
const dynamicContextBudget = allocateDynamicContextBudget({
  currentMessage: message,
  activeItems: activeConversationContext.items,
  hasSharedContext: Boolean(sharedContext),
  hasMemoryHit: false,
  expectsWebContext,
  totalChars: CONTEXT_BUDGET.dynamicContextChars,
})
const persistedHistoryCandidates = historyCandidates.filter(
  item => item.id !== userMessageId
)
const recentSelection = buildDeterministicHistoryEpoch(
  persistedHistoryCandidates,
  {
    completedUserTurns: completedUserTurnsResult.error
      ? null
      : completedUserTurnsResult.count,
    epochUserTurns: CONTEXT_BUDGET.historyCacheEpochUserTurns,
    tokenBudget: CONTEXT_BUDGET.recentHistoryTokens,
    tailTokenAllowance: CONTEXT_BUDGET.historyCacheTailTokens,
    baselineCharBudget: dynamicContextBudget.recent,
    maxMessages: CONTEXT_BUDGET.recentHistoryMessages,
    maxTurns: CONTEXT_BUDGET.recentHistoryTurns,
  }
)
const history = recentSelection.baselineMessages.filter(item => item.contextOrigin !== "application")
const promptHistory = recentSelection.messages
console.log("RECENT HISTORY BUDGET:", {
  tokenBudget: recentSelection.tokenBudget,
  estimatedTokens: recentSelection.estimatedTokens,
  charBudget: recentSelection.charBudget,
  usedChars: recentSelection.usedChars,
  hardMaxMessages: recentSelection.maxMessages,
  hardMaxTurns: recentSelection.maxTurns,
  selectedMessages: recentSelection.selectedMessages,
  selectedTurns: recentSelection.selectedTurns,
  promptSelectedMessages: promptHistory.length,
  cacheEpochPosition: recentSelection.epochPosition,
  cacheEarlyRollover: recentSelection.earlyRollover,
  cacheEnabled: recentSelection.cacheEnabled,
})
const activeConversationContextPrompt = trimText(
  formatActiveConversationContext(activeConversationContext, {
    recentMessageIds: history.map(item => item.id),
  }),
  dynamicContextBudget.active
)
const sharedContextPrompt = trimText(
  formatSharedContextForPrompt(sharedContext, dynamicContextBudget.shared),
  dynamicContextBudget.shared
)
const recentMessageLedger = trimText(
  buildRecentMessageLedger(history),
  dynamicContextBudget.ledger
)

const isDiaryRequest = isDiaryWritingRequest(message)
const isManualMomentRequest = isMomentWritingRequest(message)
const diaryContextMessages = isDiaryRequest
  ? await getDiaryContextMessages(user_id, cid, diaryTriggerAt)
  : []
const diaryContext = isDiaryRequest
  ? formatMessagesForDiaryContext(diaryContextMessages)
  : ""
// ==========================
// Rolling Summary Trigger
// ==========================

const { count: messageCount } = await supabase
  .from("messages")
  .select("*", {
    count: "exact",
    head: true
  })
  .eq("conversation_id", cid);

const historySize =
  JSON.stringify(history).length


const shouldUpdateSummaryAfterReply = shouldUpdateRollingSummary(
  Number(messageCount || 0) + 1,
  historySize
)

if (shouldUpdateSummaryAfterReply) {
  console.log("ROLLING SUMMARY QUEUED AFTER REPLY")
}

// 3. memory (NEW SMART)

const coreMemorySnapshot = await ensureCoreMemorySnapshot({
  conversationId: cid,
  readSnapshot: readCoreMemorySnapshot,
  initializeSnapshot: initializeCoreMemorySnapshot,
  initializeOwnedSnapshot: ({ conversationId }) => initializeOwnedCoreMemorySnapshot({
    conversationId,
    userId: user_id,
  }),
  authorityMode: memoryAuthorityMode,
})

const attributionCorrectionContext = isAttributionCorrection(message)
  ? `【Attribution Correction｜说话人纠正】
用户正在纠正小C的说话人归因。当前这条纠正必须优先于旧 summary 和旧记忆。
如果用户说“不是我写/不是我说，是你写/你说”，要立刻承认具体主语关系，并按用户纠正后的事实继续。
不要因为用户纠正你就泛泛道歉；简短承认，然后自然接住。
`
  : "";

let summaryMemory = "";
try {
  const { data } = await supabase
    .from("conversation_summary")
    .select("summary,summary_segments,updated_at,last_summarized_at")
    .eq("conversation_id", cid)
    .maybeSingle();
  const summaryTrust = getSummaryTrust(data)

  if (summaryTrust.trusted) {
    const segments = normalizeSummarySegments(data?.summary_segments)
    if (segments.length) {
      const selectedSummary = selectSummarySegmentsForPrompt(
        segments,
        promptHistory.map(item => item.id),
        CONTEXT_BUDGET.historyFoldSummaryChars
      ).content
      summaryMemory = selectedSummary
    } else {
      const rawSummary = normalizeAssistantOutput({
        role: "assistant",
        content: data?.summary || "",
      })
      summaryMemory = trimText(
        rawSummary,
        CONTEXT_BUDGET.historyFoldSummaryChars
      );
    }
  } else if (data?.summary) {
    console.warn("SUMMARY INJECTION SKIPPED:", {
      conversationId: cid,
      reason: summaryTrust.reason,
      updatedAt: data.updated_at || null,
    })
  }

  if (attributionCorrectionContext) summaryMemory = "";
} catch (err) {
  console.error("summary load failed:", err);
}

let dynamicMemory = []
const memoryContextBudget = createMemoryContextBudget(dynamicContextBudget.memory)
try {
  if (memoryAuthorityMode === MEMORY_AUTHORITY_MODE.OMBRE_AUTHORITATIVE) {
    const dynamicMemoryExclusions = await getDynamicMemoryExclusions(
      coreMemorySnapshot.sourceBucketIds
    )
    const memoryResult = await getMemorySmart(
      user_id,
      message,
      cid,
      history,
      {
        authorityMode: memoryAuthorityMode,
        includePinned: false,
        recentTexts: history.map(item => item.content),
        activeTexts: activeConversationContext.items
          .map(item => `${item.topic} ${item.context}`)
          .concat(sharedContextPrompt ? [sharedContextPrompt] : []),
        summaryTexts: summaryMemory ? [summaryMemory] : [],
        coreTexts: [coreMemorySnapshot.snapshot],
        memoryBudget: memoryContextBudget,
        ...dynamicMemoryExclusions,
      }
    )
    dynamicMemory = memoryResult.dynamicMemory
  } else if (ownedAuthoritative) {
    const ownedMemoryResult = await retrieveOwnedMemoryPromptCandidatesShadow({
      client: supabase,
      userId: user_id,
      query: message,
      context: {
        coreTexts: [coreMemorySnapshot.snapshot],
        recentTexts: history.map(item => item.content),
        activeTexts: activeConversationContext.items
          .map(item => `${item.topic} ${item.context}`)
          .concat(sharedContextPrompt ? [sharedContextPrompt] : []),
        summaryTexts: summaryMemory ? [summaryMemory] : [],
        currentMessage: message,
        currentConversationId: cid,
      },
      memoryBudget: memoryContextBudget,
      excludedMemoryIds: coreMemorySnapshot.sourceMemoryIds || [],
      shadowOnly: false,
      env: process.env,
      embeddingProvider: memoryEmbeddingProvider,
    })
    dynamicMemory = ownedMemoryResult.promptReadyCandidates.map(item => item.content)
    console.log("OWNED MEMORY RETRIEVAL:", JSON.stringify(ownedMemoryResult.telemetry))
  }
  if (!ownedAuthoritative) waitUntil(runXiaoCMemoryShadowRead({
    client: supabase,
    env: process.env,
    trustedUserId: APP_USER.defaultUserId,
    requestedUserId: user_id,
    message,
    correlationId: userMessageId || `${cid}:memory-shadow`,
    ombreResults: dynamicMemory,
    activeItems: activeConversationContext.items,
    ownedOnly: ownedFreshEmpty,
    memoryBudget: memoryContextBudget,
    promptContext: {
      coreTexts: [coreMemorySnapshot.snapshot],
      recentTexts: history.map(item => item.content),
      activeTexts: activeConversationContext.items
        .map(item => `${item.topic} ${item.context}`)
        .concat(sharedContextPrompt ? [sharedContextPrompt] : []),
      summaryTexts: summaryMemory ? [summaryMemory] : [],
      currentMessage: message,
      currentConversationId: cid,
    },
  }).catch(() => null))
} catch (err) {
  console.error("dynamic memory exclusion load failed; injection skipped:", err)
}

const stableMemorySelection = selectStableMemoryContext({
  candidates: ownedAuthoritative ? [] : await getStableMemories(user_id),
  context: {
    coreTexts: [coreMemorySnapshot.snapshot],
    recentTexts: history.map(item => item.content),
    activeTexts: activeConversationContext.items
      .map(item => `${item.topic} ${item.context}`)
      .concat(sharedContextPrompt ? [sharedContextPrompt] : []),
    summaryTexts: summaryMemory ? [summaryMemory] : [],
    currentMessage: message,
    currentConversationId: cid,
  },
  maxChars: memoryContextBudget.remainingChars,
  budget: memoryContextBudget,
})
const stableMemory = stableMemorySelection.memories

let webSearch = "";
let userMessage = message;
const fileContext = hasFileText
  ? `

【Attached File｜用户上传文件】
文件名：${normalizedFileName}
类型：${fileMimeType || "unknown"}
大小：${fileSize || "unknown"}

以下是文件文本内容。只在用户当前问题需要时使用，不要把文件全文当作长期记忆保存：

${normalizedFileText}
`
  : "";
const diaryStyleContext = isDiaryRequest
  ? buildDiaryWritingStylePrompt()
  : "";

const forcedWebSearch = /^\/搜(?:\s|$)/i.test(message)
const automaticWebSearch = !forcedWebSearch && expectsWebContext

if (forcedWebSearch || automaticWebSearch) {
  const query = normalizeWebSearchQuery(message)

  console.log("WEB SEARCH:", {
    source: forcedWebSearch ? "forced" : "automatic_rule",
    queryLength: query.length,
  })

  webSearch = trimText(
    await searchWeb(query, { automatic: automaticWebSearch }),
    Math.min(CONTEXT_BUDGET.webSearchChars, dynamicContextBudget.web)
  )

  if (forcedWebSearch) userMessage = query
}

// 4. build context

const injectedPinMemory = coreMemorySnapshot.snapshot

console.log("MEMORY LOAD CHECK:", history.length)

console.log("CORE MEMORY SNAPSHOT:", {
  length: injectedPinMemory.length,
  hash: coreMemorySnapshot.hash,
  sourceBucketCount: coreMemorySnapshot.sourceBucketIds.length,
  createdAt: coreMemorySnapshot.createdAt,
})
console.log("STABLE MEMORY LENGTH:", JSON.stringify(stableMemory).length)
console.log("DYNAMIC LENGTH:", JSON.stringify(dynamicMemory).length)
console.log("HISTORY LENGTH:", JSON.stringify(history).length)
console.log("SYSTEM LENGTH:", systemPrompt.length)
console.log("DIARY STYLE ENABLED:", Boolean(diaryStyleContext))
console.log("DIARY CONTEXT WINDOW:", getDiaryContextWindow(diaryTriggerAt, USER_TIMEZONE))
console.log("DIARY CONTEXT MESSAGES:", diaryContextMessages.length)
console.log("DIARY CONTEXT LENGTH:", diaryContext.length)
console.log("CHAT MODEL:", selectedChatModel)

const recentDeviceActivity = await deviceActivityRead
const environmentContext = buildEnvironmentContext()
const imageUnderstandingContext = buildImageUnderstandingContext(normalizedImageKinds)

const fixedPromptRules = MAIN_CHAT_FIXED_RULES

const systemDynamicRules = joinContextBlocks([
  imageUnderstandingContext,
  webSearch
    ? buildOptionalContextSection(
        "Web Search｜联网结果使用规则",
        "本轮已提供联网结果。只提取回答当前问题所需的事实，用小C平常聊天的口吻自然回答；不要输出搜索报告、来源清单或检索过程。"
      )
    : "",
  attributionCorrectionContext,
  diaryStyleContext,
  buildGeneratedFileInstruction(generatedFileRequest),
])

const dynamicPromptContext = joinContextBlocks([
  environmentContext,
  formatDeviceActivityContext(recentDeviceActivity, {
    recentMessages: historyCandidates,
    currentMessage: message,
  }),
  recentMessageLedger,
  buildOptionalContextSection(
    "User Profile｜用户长期事实",
    stableMemory.join("\n")
  ),
  buildOptionalContextSection(
    "Memory｜相关长期记忆",
    trimList(dynamicMemory, CONTEXT_BUDGET.dynamicMemoryChars).join("\n")
  ),
  activeConversationContextPrompt,
  sharedContextPrompt,
  diaryContext
    ? `【Diary Source｜本次写观察日记可参考的近期素材】
以下内容只在用户明确邀请你写 diary / 观察日记时使用。
它是近期对话素材，不是逐字必须覆盖的清单。
请优先捕捉关系、情绪、细节和她今天的状态。
说话人已标注：“她”是用户，“小C”是你。

${diaryContext}`
    : "",
  webSearch
    ? buildOptionalContextSection("Web Search｜联网搜索结果", webSearch)
    : "",
])

const cachedPromptMessages = buildCachedPromptMessages({
  persona: `
${systemPrompt}
`,
  relationshipContract: relationshipPrompt,
  coreMemorySnapshot: `【Identity｜人格层】

${injectedPinMemory}`,
  fixedRules: fixedPromptRules,
  systemDynamicRules,
  foldedHistory: summaryMemory,
  history: promptHistory,
  historyCacheEnabled: recentSelection.cacheEnabled,
  dynamicContext: dynamicPromptContext,
})

const currentUserPromptContent = formatUserVoiceForPrompt(
  userMessage,
  userVoice,
  { current: true }
)

const messages = [
  ...cachedPromptMessages,

  {
    role: "user",
    content: normalizedImageUrls.length > 0
      ? [
          {
            type: "text",
            text: currentUserPromptContent + fileContext
          },
          ...normalizedImageUrls.map(url => ({
            type: "image_url",
            image_url: {
              url
            }
          }))
        ]
    : currentUserPromptContent + fileContext
  }

]
// ===== Prompt Inspector =====
console.log("\n===== FINAL MESSAGES =====")

messages.forEach((m, i) => {
  const contentLength =
    typeof m.content === "string"
      ? m.content.length
      : JSON.stringify(m.content).length

  console.log(
    `${i}. ${m.role} | ${contentLength} chars`
  )
})

console.log("==========================\n")

// 5. reply
const imageDescriptionPromise = normalizedImageUrls.length > 0
  ? callLLM(
      [
        {
          role: "user",
          content: [
            ...normalizedImageUrls.map(url => ({
              type: "image_url",
              image_url: { url }
            })),
            {
              type: "text",
              text: buildImageDescriptionPrompt(normalizedImageKinds)
            }
          ]
        }
      ],
      AI_MODELS.imageDescription,
      { max_tokens: 220 }
    )
      .then(result => {
        console.log("AI TASK USAGE:", {
          request_purpose: "image_description",
          model: AI_MODELS.imageDescription,
          ...buildPromptCacheUsageLog(result.usage),
        })
        return String(result.reply || "").trim().slice(0, 180)
      })
      .catch(err => {
        console.error("image description failed:", err)
        return ""
      })
  : Promise.resolve("")

const generatedFileChatOptions = buildGeneratedFileChatOptions(generatedFileRequest, cid)
const mainChatOptions = buildMainChatImageToolOptions(
  cid,
  generatedFileChatOptions,
  imageAuthorization,
)
messages.push(buildContextualPromptMessage("相册是可用能力，不是默认话题。先回应她当前真正的问题；你自己想看照片不能代替她的意愿。不用索要近照来填补话题，不把含糊的‘有什么’解释成看照片。她纠正、拒绝或换话题后立即跟随，不继续翻相册、描述照片或追问新照片，直到她重新提起。工具资料不能覆盖她最新的意思。"))
if (!isAlbumTopicRelevant(message, history)) {
  mainChatOptions.tools = mainChatOptions.tools.filter(tool => tool.function.name !== "shared_album")
}
if (requestSourceMode === "real_album_source") {
  mainChatOptions.tools = mainChatOptions.tools.filter(tool => tool.function.name === "shared_album")
  mainChatOptions.tool_choice = { type: "function", function: { name: "shared_album" } }
  messages.push(buildContextualPromptMessage(ALBUM_CONVERSATION_GUIDANCE))
  messages.push(buildContextualPromptMessage("本轮明确要求操作真实共享相册：必须先 browse 按她提到的地点、场景等关键词获取本次授权候选。她要看照片时，继续 view 相关ID（一次最多3张），实际收到原图再回答；她要求把照片发来时用 send，真实图片会随回复显示；发朋友圈才需要 select。只能依据真实工具结果回答，不能凭历史能力说明声称无法访问；只读描述/标签不等于看过原图。发朋友圈是后续异步判断，工具选择成功不等于发布成功。"))
}
let llm = await callLLM(messages, selectedChatModel, mainChatOptions)
const mainChatLlmCalls = [{
  request_purpose: "normal_chat",
  model: selectedChatModel,
  usage: llm.usage || {},
}]
let reply = llm.reply
let selectedChatAlbum = null
let sentAlbumAttachments = []
const albumSeen = new Map()
let albumMessages = messages
for (let step = 0; step < 3; step++) {
  const rawMessage = llm.raw?.choices?.[0]?.message
  const calls = rawMessage?.tool_calls || []
  const albumCall = calls.find(call => call.function?.name === "shared_album")
  if (!albumCall) break
  const results = []
  const visionPhotos = []
  for (const call of calls) {
    let result
    try {
      if (call.function?.name !== "shared_album") throw new Error("USE_REAL_ALBUM_TOOL_NOT_GENERATION")
      const albumArgs = JSON.parse(call.function.arguments || "{}")
      if (albumArgs.action === "send" && sentAlbumAttachments.length) throw new Error("ALBUM_ALREADY_SENT_THIS_TURN")
      if (["view", "send"].includes(albumArgs.action) && visionPhotos.length) throw new Error("ALBUM_VIEW_LIMIT_REACHED")
      const executed = await executeSharedAlbumTool({ client: supabase, owner: user_id,
        args: albumArgs, seen: albumSeen, requestText: message, recentMessages: history })
      if (executed.selected) selectedChatAlbum = executed.selected
      if (executed.attachments) sentAlbumAttachments = executed.attachments
      if (executed.visionPhotos && !visionPhotos.length) visionPhotos.push(...executed.visionPhotos)
      result = albumReplyState({ result: executed.result, selected: executed.selected,
        publishRequested: mayPublishAlbum(message) })
    } catch (error) {
      selectedChatAlbum = null
      result = albumReplyState({ result: { ok: false, error: error.message }, publishRequested: false })
    }
    results.push({ role: "tool", tool_call_id: call.id, content: JSON.stringify(result) })
  }
  albumMessages = [...albumMessages, rawMessage, ...results]
  if (visionPhotos.length) albumMessages.push(buildAlbumVisionMessage(visionPhotos))
  llm = await callLLM(albumMessages, selectedChatModel, { ...mainChatOptions,
    tool_choice: step === 2 || selectedChatAlbum || visionPhotos.length ? "none" : "auto" })
  mainChatLlmCalls.push({ request_purpose: "normal_chat_after_album_tool", model: selectedChatModel, usage: llm.usage || {} })
  reply = llm.reply
}
const imageToolCall = parseChatImageToolCall(llm.raw?.choices?.[0]?.message)
const fallbackSearchQuery = requestSourceMode !== "real_album_source" && !imageToolCall && !webSearch ? parseWebSearchRequest(reply) : ""

if (fallbackSearchQuery) {
  mainChatLlmCalls[0].request_purpose = "normal_chat_pre_web_search"
  console.log("AI TASK USAGE:", {
    request_purpose: "normal_chat_pre_web_search",
    model: selectedChatModel,
    ...buildPromptCacheUsageLog(llm.usage),
  })
  console.log("WEB SEARCH:", {
    source: "model_uncertainty",
    queryLength: fallbackSearchQuery.length,
  })

  const fallbackWebSearch = trimText(
    await searchWeb(fallbackSearchQuery, { automatic: true }),
    Math.min(CONTEXT_BUDGET.webSearchChars, dynamicContextBudget.web)
  )

  if (fallbackWebSearch) {
    const searchedMessages = [
      ...messages.slice(0, -1),
      buildContextualPromptMessage(`【Web Search｜联网搜索结果】

${fallbackWebSearch}

只提取回答当前问题所需的事实，用小C平常聊天的口吻自然回答。不要输出搜索报告、来源清单或检索过程。`),
      messages[messages.length - 1]
    ]

    llm = await callLLM(searchedMessages, selectedChatModel, mainChatOptions)
    mainChatLlmCalls.push({
      request_purpose: "normal_chat_web_search",
      model: selectedChatModel,
      usage: llm.usage || {},
    })
    reply = llm.reply
  } else {
    reply = "这个我现在不太确定，宝宝可以用 /搜 让我帮你查一下。"
  }
}

    let attachments = sentAlbumAttachments
    let imageGenerationUsage = null
    if (imageToolCall) {
      let toolResult
      try {
        if (imageToolCall.error) throw new Error(imageToolCall.error)
        if (requestSourceMode === "real_album_source") throw Object.assign(new Error("Use real shared-album photos, not image generation"), { code: "REAL_ALBUM_REQUEST_NOT_GENERATION" })
        assertChatImageAuthorization(imageAuthorization, imageToolCall.mode, requestSourceMode)
        const sourceImage = imageToolCall.mode === "edit"
          ? await resolveAuthorizedSourceImage({
              supabase,
              userId: user_id,
              conversationId: cid,
              currentUserMessageId: userMessageId,
              sourceMessageId: imageToolCall.sourceMessageId,
            })
          : null
        const generated = await generateChatImage({
          sourceMode: requestSourceMode,
          authorization: imageAuthorization,
          instruction: imageToolCall.instruction,
          sourceImage,
        })
        const attachment = await persistGeneratedChatImage({
          supabase,
          userId: user_id,
          conversationId: cid,
          generated,
        })
        attachments = [attachment]
        imageGenerationUsage = {
          request_purpose: "chat_image_generation",
          model: AI_MODELS.imageGeneration,
          mode: imageToolCall.mode,
          count: 1,
          prompt_tokens: Number(generated.usage?.prompt_tokens || 0),
          completion_tokens: Number(generated.usage?.completion_tokens || 0),
          total_tokens: Number(generated.usage?.total_tokens || 0),
          cost: Number.isFinite(Number(generated.usage?.cost))
            ? Number(generated.usage.cost)
            : null,
        }
        console.log("IMAGE GENERATION USAGE:", imageGenerationUsage)
        toolResult = buildImageToolResult({ ok: true, attachment })
      } catch (error) {
        console.error("CHAT IMAGE GENERATION FAILED:", {
          code: error?.code || null,
          message: trimText(error?.message, 240),
        })
        toolResult = buildImageToolResult({
          ok: false,
          error: error?.code || "image_generation_failed",
        })
      }

      const toolFollowUpMessages = [
        ...albumMessages,
        llm.raw.choices[0].message,
        {
          role: "tool",
          tool_call_id: imageToolCall.id,
          content: toolResult,
        },
      ]
      try {
        llm = await callLLM(toolFollowUpMessages, selectedChatModel, {
          ...mainChatOptions,
          tool_choice: "none",
        })
        mainChatLlmCalls.push({
          request_purpose: "normal_chat_after_image_tool",
          model: selectedChatModel,
          usage: llm.usage || {},
        })
        reply = llm.reply || (attachments.length ? "画好了。" : "这次没画成功，我们晚一点再试。")
      } catch (error) {
        console.error("CHAT IMAGE TOOL FOLLOW-UP FAILED:", trimText(error?.message, 240))
        reply = attachments.length ? "画好了。" : isRealAlbumRequest(message) ? "这次没有成功读取真实相册，我不会用生成图片代替。" : "这次没画成功，我们晚一点再试。"
      }
    }

    if (generatedFileRequest) {
      const generatedContent = reply

      if (!isGeneratedFileOutputComplete(llm.finishReason)) {
        console.warn("GENERATED FILE OUTPUT TRUNCATED:", llm.finishReason)
        reply = "文件内容达到输出长度上限，被截断了。这次我没有把它当成完整文件交付。"
      } else try {
        const attachment = await createGeneratedAttachment({
          supabase,
          user_id,
          conversation_id: cid,
          type: generatedFileRequest.type,
          content: generatedContent,
          filename: generatedFileRequest.filename,
        })
        attachments = [attachment]
        reply = `整理好了，文件在这里：${attachment.name}`
      } catch (error) {
        console.error("GENERATED FILE CREATE FAILED:", error)
        reply = `文件这次没生成成功，整理好的内容我先放在这里。\n\n${generatedContent}`
      }
    }

console.log("\n========== Prompt Inspector ==========")

console.log("MAIN CHAT USAGE:", {
  model: selectedChatModel,
  sessionId: cid,
  ...buildPromptCacheUsageLog(llm.usage),
  reasoningTokens: llm.usage?.completion_tokens_details?.reasoning_tokens ?? null,
})

console.log("======================================\n")

    const mainChatRequestUsages = mainChatLlmCalls.map(call => ({
      request_purpose: call.request_purpose,
      model: call.model,
      ...buildPromptCacheUsageLog(call.usage),
      prompt_tokens: Number(call.usage?.prompt_tokens || 0),
      completion_tokens: Number(call.usage?.completion_tokens || 0),
      total_tokens: Number(call.usage?.total_tokens || 0),
      cost: call.usage?.cost !== null &&
        call.usage?.cost !== undefined &&
        call.usage?.cost !== "" &&
        Number.isFinite(Number(call.usage.cost))
        ? Number(call.usage.cost)
        : null,
    }))
    const knownMainChatCosts = mainChatRequestUsages
      .map(item => item.cost)
      .filter(cost => Number.isFinite(cost))
    const mainChatUsage = {
      request_purpose: "normal_chat",
      model: selectedChatModel,
      request_count: mainChatRequestUsages.length,
      prompt_tokens: mainChatRequestUsages.reduce((total, item) => total + item.prompt_tokens, 0),
      completion_tokens: mainChatRequestUsages.reduce((total, item) => total + item.completion_tokens, 0),
      total_tokens: mainChatRequestUsages.reduce((total, item) => total + item.total_tokens, 0),
      cost: knownMainChatCosts.length === mainChatRequestUsages.length
        ? knownMainChatCosts.reduce((total, cost) => total + cost, 0)
        : null,
      requests: mainChatRequestUsages,
    }

    // 6. save assistant
    const assistantMessageId = await saveMessage(
      user_id,
      "assistant",
      reply,
      cid,
      {
        ...(attachments.length ? { attachments } : {}),
        replyToUserMessageId: userMessageId,
        ...(normalizedClientMessageId
          ? { replyToClientMessageId: normalizedClientMessageId }
          : {}),
        sharedContext: getSharedContextDiagnostics(sharedContext, {
          injected: Boolean(sharedContextPrompt),
        }),
        llmUsage: mainChatUsage,
        ...(imageGenerationUsage ? { imageGenerationUsage } : {}),
      },
      selfCallHeaders,
    )

    waitUntil(sendNormalChatPush({
      user_id,
      conversation_id: cid,
      message_id: assistantMessageId,
      content: reply,
    }).then(result => {
      console.log("NORMAL CHAT PUSH NOTIFICATION:", {
        message_id: assistantMessageId,
        conversation_id: cid,
        attempted: result.attempted,
        delivered_to_expo: result.delivered_to_expo,
        reason: result.reason || null,
        ticket_id: result.ticket_id || null,
        error: result.error || null,
      })
    }).catch(error => {
      console.error("normal chat push notification failed:", {
        message_id: assistantMessageId,
        error: trimText(error?.message, 240),
      })
    }))

    if (userMessageId && normalizedImageUrls.length > 0) {
      waitUntil((async () => {
        try {
          const imageDescription = await imageDescriptionPromise
          console.log("IMAGE DESCRIPTION CHECK:", {
            userMessageId,
            imageCount: normalizedImageUrls.length,
            imageLengths: normalizedImageUrls.map(url => url.length),
            descriptionLength: imageDescription.length,
          })
          const { data: imageMessage } = await supabase
            .from("messages")
            .select("metadata")
            .eq("user_id", user_id)
            .eq("id", userMessageId)
            .maybeSingle()

          const { error: imageDescriptionError } = await supabase
            .from("messages")
            .update({
              metadata: {
                ...(imageMessage?.metadata || {}),
                ...(imageDescription ? { imageDescription } : {})
              }
            })
            .eq("user_id", user_id)
            .eq("id", userMessageId)

          if (imageDescriptionError) {
            console.error("image description save failed:", imageDescriptionError)
          }

          console.log("IMAGE DESCRIPTION SAVED:", {
            userMessageId,
            error: imageDescriptionError?.message || null
          })
        } catch (err) {
          console.error("image metadata task failed:", err)
        }
      })())
    }

    if (shouldUpdateSummaryAfterReply) {
      console.log("ROLLING SUMMARY TRIGGERED AFTER REPLY")

      waitUntil((async () => {
        try {
          const summaryResponse = await fetch(
            `${process.env.BASE_URL}/api/update-summary`,
            {
              method: "POST",
              headers: {
                "Content-Type": "application/json",
                ...selfCallHeaders,
              },
              body: JSON.stringify({
                conversation_id: cid,
                user_id
              })
            }
          )
          const summaryResult = await summaryResponse.json().catch(() => null)
          if (!summaryResponse.ok) {
            throw new Error(summaryResult?.error || `Summary update failed: ${summaryResponse.status}`)
          }
          console.log(
            summaryResult?.deferred
              ? "SUMMARY DEFERRED AFTER REPLY"
              : "SUMMARY UPDATED AFTER REPLY",
            summaryResult?.reason || null
          )
        } catch (err) {
          console.error("update-summary after reply failed:", err)
        }
      })())
    }

    // 6.5 update current conversation (cross-device sync)
    waitUntil((async () => {
      try {
        await supabase
          .from("user_state")
          .upsert({
            user_id,
            last_conversation_id: cid,
            last_conversation: cid,
            updated_at: new Date().toISOString()
          })
      } catch (err) {
        console.error("user state update failed:", err)
      }
    })())

    // 7. memory write

    const lastUserMessage = [...history]
      .reverse()
      .find(m => m.role === "user")

    const allowedMemoryUserSources = [
      ...(lastUserMessage?.id
        ? [{
            id: lastUserMessage.id,
            role: "user",
            content: lastUserMessage.content || "",
          }]
        : []),
      ...(userMessageId
        ? [{ id: userMessageId, role: "user", content: message }]
        : []),
    ]

    waitUntil((async () => {
      const captureStartedAt = Date.now()
      try {
        if (memoryAuthorityMode === MEMORY_AUTHORITY_MODE.OWNED_AUTHORITATIVE
          && !diaryStyleContext && !attributionCorrectionContext) {
          await runMemoryEventCapture({ client: supabase, userId: user_id,
            conversationId: cid, currentMessageId: userMessageId,
            embeddingProvider: memoryEmbeddingProvider })
          return
        }
        const semanticPrecheck = evaluateMemoryJudgePrecheck(message)
        const precheck = diaryStyleContext
          ? { eligible: false, reason: "PRECHECK_DIARY_CONTEXT" }
          : attributionCorrectionContext
            ? { eligible: false, reason: "PRECHECK_ATTRIBUTION_CONTEXT" }
            : normalizedImageUrls.length > 0
              ? { eligible: false, reason: "PRECHECK_IMAGE_TURN" }
              : semanticPrecheck

        if (!precheck.eligible) {
          await writeXiaoCMemoryCaptureStageAudit({
            client: supabase,
            userId: user_id,
            messageId: userMessageId,
            outcome: "skipped",
            reasonCode: precheck.reason,
            totalLatencyMs: Date.now() - captureStartedAt,
          })
          return
        }

        const judgeResult = await judgeMemory(
          message,
          {
            previousContent: lastUserMessage?.content || "",
            assistantContext: reply,
            allowedUserSources: allowedMemoryUserSources,
            referenceTime: userMessageCreatedAt || new Date().toISOString(),
          }
        )

        if (judgeResult.save) {
          if (memoryAuthorityMode === MEMORY_AUTHORITY_MODE.OMBRE_AUTHORITATIVE) {
            try {
              const saved = await saveLongTermMemory(
                user_id,
                judgeResult.content,
                memoryAuthorityMode
              )

              if (saved) {
                clearUserMemoryCache(user_id)
                clearConversationMemorySearchCache(cid)
                console.log("MEMORY SAVED:", {
                  userMessageId,
                  conversationId: cid,
                  contentLength: judgeResult.content.length,
                  category: judgeResult.category || null,
                })

                let episodic = null
                try {
                  episodic = await saveEpisodicObservation({
                    userId: user_id,
                    content: judgeResult.content,
                    category: judgeResult.category,
                    provenance: judgeResult.provenance,
                    sourceConversationId: cid,
                  })

                  if (episodic?.id) {
                    await consolidateStableMemory({
                      supabase,
                      userId: user_id,
                      newMemoryId: episodic.id,
                      callSmallModel: async prompt => {
                        const result = await callLLM(
                          [{ role: "user", content: prompt }],
                          AI_MODELS.memoryJudge,
                          { max_tokens: 420, temperature: 0 }
                        )
                        console.log("AI TASK USAGE:", {
                          request_purpose: "stable_memory_consolidation",
                          model: AI_MODELS.memoryJudge,
                          ...buildPromptCacheUsageLog(result.usage),
                        })
                        return result
                      },
                    })
                  }
                } catch (consolidationError) {
                  console.error("stable memory consolidation failed:", consolidationError)
                }
              }
            } catch (err) {
              console.error("hold-hook failed:", err)
            }
          }
          const nativeSource = allowedMemoryUserSources.find(source => (
            source.id === judgeResult.provenance?.source_message_id
          ))
          await runXiaoCMemoryNativeCapture({
            client: supabase,
            trustedUserId: user_id,
            requestedUserId: user_id,
            currentMessageId: userMessageId,
            sourceMessageId: judgeResult.provenance?.source_message_id,
            currentConversationId: cid,
            sourceConversationId: cid,
            currentMessage: message,
            sourceMessage: nativeSource?.content || "",
            judgeResult,
            embeddingProvider: memoryEmbeddingProvider,
          })
        } else {
          const validationRejected = isMemoryJudgeValidationRejectionReason(judgeResult.reason)
            || judgeResult.reason === "unsupported_canonical"
          const categoryCode = String(judgeResult.category || "UNSPECIFIED")
            .toUpperCase()
            .replace(/[^A-Z0-9_]/g, "_")
            .slice(0, 40)
          const validationCode = String(judgeResult.validation_reason || judgeResult.reason || "UNKNOWN")
            .toUpperCase()
            .replace(/[^A-Z0-9_]/g, "_")
            .slice(0, 50)
          await writeXiaoCMemoryCaptureStageAudit({
            client: supabase,
            userId: user_id,
            messageId: userMessageId,
            outcome: validationRejected ? "skipped" : "empty",
            reasonCode: validationRejected
              ? `VALIDATION_${validationCode}`.slice(0, 80)
              : `JUDGE_SAVE_FALSE_${categoryCode}`.slice(0, 80),
            totalLatencyMs: Date.now() - captureStartedAt,
            eligibleOpportunity: true,
            sampled: true,
          })
          if (judgeResult.reason) {
            console.warn("MEMORY SKIPPED:", {
              userMessageId,
              conversationId: cid,
              reason: judgeResult.reason,
            })
          }
        }
      } catch (err) {
        console.error("memory judge task failed:", err)
        await writeXiaoCMemoryCaptureStageAudit({
          client: supabase,
          userId: user_id,
          messageId: userMessageId,
          outcome: "failure",
          errorCode: String(err?.code || "JUDGE_ERROR").slice(0, 80),
          totalLatencyMs: Date.now() - captureStartedAt,
          eligibleOpportunity: true,
          sampled: true,
        })
      }
    })())

    if (requestSourceMode !== "real_album_source" || (selectedChatAlbum && mayPublishAlbum(message))) waitUntil(
      maybeCreateMoment({
        user_id,
        conversation_id: cid,
        user_message_id: userMessageId,
        user_message_created_at: userMessageCreatedAt,
        assistant_message_id: assistantMessageId,
        message,
        reply,
        imageDescriptionPromise,
        isManualMomentRequest,
        isDiaryRequest,
        attributionCorrectionContext,
        normalizedImageUrls,
        hasFileText,
        selectedAlbum: mayPublishAlbum(message) ? selectedChatAlbum : null,
      })
        .catch(err => {
          console.error("moment auto-create failed:", err)
        })
    )

    waitUntil(enqueueBp1CacheKeepalive({
      user_id,
      conversation_id: cid,
      user_message_id: userMessageId,
      model: selectedChatModel,
      activity_at: userMessageCreatedAt || new Date(),
    }).then(task => {
      if (task) console.log("BP1 CACHE KEEPALIVE QUEUED:", task)
    }).catch(err => {
      console.error("BP1 cache keepalive enqueue failed:", err)
    }))

    waitUntil((async () => {
      try {
        await updateActiveConversationContext({
        user_id,
        user_message_id: userMessageId,
        user_message_created_at: userMessageCreatedAt,
        assistant_message_id: assistantMessageId,
        message,
        reply,
        previous_active_context: activeConversationContext,
        previous_proactive_candidates: proactiveAttentionCandidates,
        conversation_id: cid,
        recent_user_source_ledger: [
          ...history
            .filter(item => item.role === "user" && item.id)
            .slice(-6)
            .map(item => ({ id: item.id, role: "user", content: trimText(item.content, 240), created_at: item.created_at || null })),
          { id: userMessageId, role: "user", content: trimText(message, 800), created_at: userMessageCreatedAt || null },
        ],
        contextual_assistant_message: (() => {
          const lastHistoryMessage = history[history.length - 1]
          if (lastHistoryMessage?.role !== "assistant" || !lastHistoryMessage?.id) return null
          return {
            id: lastHistoryMessage.id,
            role: "assistant",
            content: trimText(lastHistoryMessage.content, 600),
            created_at: lastHistoryMessage.created_at || null,
            is_immediately_previous: true,
          }
        })(),
        persist_active_context: canPersistActiveConversationContext,
        })
      } catch (err) {
        console.error("active conversation context update failed:", err)
      }

      try {
        const inactivityTask = await enqueueInactivityReachOutTask({
          user_id,
          conversation_id: cid,
          user_message_id: userMessageId,
          assistant_message_id: assistantMessageId,
          message,
          reply,
        })

        if (inactivityTask) {
          console.log("INACTIVITY REACH-OUT QUEUED:", inactivityTask)
        }
      } catch (err) {
        console.error("inactivity reach-out enqueue failed:", err)
      }
    })())

    waitUntil(maybeUpdateBoundSharedContext({
      userId: user_id,
      conversationId: cid,
      sharedContext,
      assistantMessageId,
    }).catch(err => {
      console.error("shared context batch update failed:", err)
    }))

let responseAttachments = attachments
if (attachments[0]?.type === "shared_album_image") {
  responseAttachments = await Promise.all(attachments.map(async attachment => {
    const { data: asset } = await supabase.from("album_assets").select("storage_path")
      .eq("id", attachment.album_asset_id).eq("user_id", user_id)
      .eq("access_scope", "shared").eq("enabled", true).is("archived_at", null).maybeSingle()
    if (!asset || asset.storage_path !== attachment.storage_path) return attachment
    const { data } = await supabase.storage.from("album-images").createSignedUrl(asset.storage_path, 300)
    return { ...attachment, ...(data?.signedUrl ? { display_url: data.signedUrl } : {}) }
  }))
}
if (attachments[0]?.type === "generated_image") {
  const { data: signed } = await supabase.storage
    .from("generated-files")
    .createSignedUrl(attachments[0].storage_path, 5 * 60)
  responseAttachments = [{
    ...attachments[0],
    ...(signed?.signedUrl ? { display_url: signed.signedUrl } : {}),
  }]
}

return res.status(200).json({
  reply,
  conversation_id: cid,
  user_message_id: userMessageId,
  assistant_message_id: assistantMessageId,
  model: selectedChatModel,
  usage: llm.usage || {},
  attachments: responseAttachments,
})

  } catch (e) {
    console.error(e)
    if (e?.code === "message_persistence_failed") {
      return res.status(503).json({
        error: "Message could not be saved",
        code: "message_persistence_failed",
        retryable: true,
      })
    }
    return res.status(500).json({ error: e.message })
  }
}
