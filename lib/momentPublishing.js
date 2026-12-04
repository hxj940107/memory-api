const MOMENT_TARGET = "(?:朋友圈|动态)"
const MOMENT_QUANTITY = "(?:一条|一个|个|条|一下|下)"

export function isMomentWritingRequest(message) {
  const text = String(message || "").trim()

  if (!text) return false

  const targetAfterAction = new RegExp(
    `(?:发|写|来)${MOMENT_QUANTITY}?${MOMENT_TARGET}`
  )
  const explicitGeneration = new RegExp(
    `(?:生成|更新)${MOMENT_QUANTITY}${MOMENT_TARGET}`
  )
  const actionAfterTarget = new RegExp(
    `${MOMENT_TARGET}[，, ]*(?:给我|帮我|替我|现在)?(?:发|写|来|生成|更新)${MOMENT_QUANTITY}`
  )

  return targetAfterAction.test(text) ||
    explicitGeneration.test(text) ||
    actionAfterTarget.test(text)
}

export function isMomentTechnicalDiscussion(message) {
  const text = String(message || "")

  const livedTechnicalMoment = /(?:我|我们|她|小天使|老婆).{0,16}(?:正在|还在|在|刚刚|刚|今晚|今夜|半夜|昨晚|今天).{0,16}(?:debug|调试|排查|改\s*bug|修\s*bug|写代码|弄后端)/i.test(text) ||
    /^(?:正在|还在|在|刚刚|刚|今晚|今夜|半夜|昨晚|今天).{0,16}(?:debug|调试|排查|改\s*bug|修\s*bug|写代码|弄后端)/i.test(text)

  if (livedTechnicalMoment) return false

  return /(主动触发|触发(?:机制|条件|逻辑)?|发布(?:逻辑|机制|流程|功能)|生成逻辑|功能|UI|界面|按钮|气泡|侧边栏|字体|图标|布局|留白|前端|后端|代码|接口|API|token|OpenRouter|Vercel|Railway|Expo|EAS|GitHub|push|pull|部署|日志|bug|报错|测试|模型|prompt|解析|数据库|worker|cron|定时任务)/i.test(text)
}

export function isInvalidMomentText(text) {
  if (typeof text !== "string") return true

  const value = String(text || "").trim()

  if (!value || value.length > 80) return true

  if (
    /用户|对话对象|本次对话|聊天中|表达了|提到了|讨论了|总结|记录一下|报告|任务|功能说明|心理分析|情绪状态/.test(
      value
    )
  ) {
    return true
  }

  if (/^(今天|刚刚)?(我们|小C和她).*(聊了|讨论了|说了)/.test(value)) {
    return true
  }

  if (/<\/?(?:thinking|reasoning|analysis)>/i.test(value)) return true

  if (
    /^```/i.test(value) ||
    /^(?:system|assistant|user)\s*[:：]/i.test(value) ||
    /系统(?:提示|指令)|输出格式|直接输出|不要加任何说明/.test(value)
  ) {
    return true
  }

  if (
    /["']?(?:shouldPost|source_message_id|text|image|priority|share_mode|event_time)["']?\s*[:=]/i.test(value) ||
    /^[\[{].*[\]}]$/s.test(value)
  ) {
    return true
  }

  if (/^(?:thinking|reasoning|analysis|classification|category|label)\s*[:=]?/i.test(value)) {
    return true
  }

  const englishLabel = /^[a-z][a-z0-9 _/-]*$/i.test(value) &&
    value.length <= 40 &&
    value.split(/\s+/).length <= 5

  return englishLabel
}

export function parseMomentCandidate(raw) {
  const text = String(raw || "").trim()
  const jsonText = text
    .replace(/^```json\s*/i, "")
    .replace(/^```\s*/i, "")
    .replace(/```$/i, "")
    .trim()

  try {
    const data = JSON.parse(jsonText)
    const shareMode = ["immediate", "delayed"].includes(data.share_mode)
      ? data.share_mode
      : null
    const parsedEventTime = data.event_time ? new Date(data.event_time) : null
    const coverage = ["fresh_unshared", "mentioned_not_explored", "fully_discussed"]
      .includes(data.coverage)
      ? data.coverage
      : null
    const motivation = [
      "humor",
      "affection",
      "pride",
      "jealousy",
      "observation",
      "reflection",
      "sharing",
      "none",
    ].includes(data.motivation)
      ? data.motivation
      : null
    const audienceFit = ["public_share", "private_only", "not_worth_posting"]
      .includes(data.audience_fit)
      ? data.audience_fit
      : null
    const expressionMode = ["new_event", "retrospective_scene", "new_reaction"]
      .includes(data.expression_mode)
      ? data.expression_mode
      : null
    const materialScope = ["shared_life", "xiaoc_independent", "xiaoc_thought"]
      .includes(data.material_scope)
      ? data.material_scope
      : null
    const narrativePermission = [
      "shared_life",
      "user_with_third_party",
      "xiaoc_independent",
      "uncertain",
    ].includes(data.narrative_permission)
      ? data.narrative_permission
      : null

    return {
      parseFailed: false,
      grounding: data.grounding || null,
      errorSummary: null,
      shouldPost: Boolean(data.shouldPost),
      text: String(data.text || "").trim().slice(0, 80),
      image: String(data.image || "").trim() || null,
      priority: Math.round(Math.max(1, Math.min(3, Number(data.priority) || 1))),
      sourceMessageId: String(data.source_message_id || "").trim() || null,
      coverage,
      motivation,
      audienceFit,
      expressionMode,
      materialScope,
      narrativePermission,
      shareMode,
      eventTime: parsedEventTime && Number.isFinite(parsedEventTime.getTime())
        ? parsedEventTime.toISOString()
        : null,
    }
  } catch (error) {
    return {
      parseFailed: true,
      errorSummary: error?.message || "Invalid JSON",
      shouldPost: null,
      text: "",
      image: null,
      priority: 1,
      sourceMessageId: null,
      coverage: null,
      motivation: null,
      audienceFit: null,
      expressionMode: null,
      materialScope: null,
      narrativePermission: null,
      shareMode: null,
      eventTime: null,
    }
  }
}

export function getMomentCandidateAdmission(candidate, { manual = false } = {}) {
  if (!candidate?.shouldPost) return { admitted: false, reason: "model_declined" }

  if (!candidate.coverage || !candidate.motivation || !candidate.audienceFit || !candidate.expressionMode) {
    return { admitted: false, reason: "missing_admission_judgment" }
  }

  if (candidate.motivation === "none") {
    return { admitted: false, reason: "no_posting_motivation" }
  }

  if (candidate.audienceFit !== "public_share") {
    return {
      admitted: false,
      reason: candidate.audienceFit === "private_only"
        ? "private_only"
        : "not_worth_posting",
    }
  }

  if (candidate.coverage === "fully_discussed" && candidate.expressionMode !== "new_reaction") {
    return { admitted: false, reason: "already_fully_discussed" }
  }

  if (!candidate.materialScope || !candidate.narrativePermission) {
    return { admitted: false, reason: "missing_material_provenance" }
  }

  return { admitted: true, reason: manual ? "manual_public_share" : "admitted" }
}
