import { isLocalConversationEvidence } from "./conversationEvidence.js"
import { AI_MODELS } from "./aiConfig.js"

const SHANGHAI_TIMEZONE = "Asia/Shanghai"

function normalizeText(value) {
  return String(value || "")
    .toLowerCase()
    .replace(/\s+/g, "")
    .replace(/[，。！？、；：,.!?;:'"“”‘’（）()\[\]【】\-_]/g, "")
}

function grams(value, size = 3) {
  const text = normalizeText(value)
  const result = new Set()
  for (let index = 0; index <= text.length - size; index += 1) {
    result.add(text.slice(index, index + size))
  }
  return result
}

function hasSharedPhrase(left, right, minChars = 4) {
  const genericPhrases = new Set([
    "今天早上", "今天上午", "今天中午", "今天下午", "今天晚上",
    "明天早上", "明天上午", "明天中午", "明天下午", "明天晚上",
    "小C主动", "她今天说", "她刚刚说",
  ])
  const shorter = left.length <= right.length ? left : right
  const longer = left.length <= right.length ? right : left
  for (let index = 0; index <= shorter.length - minChars; index += 1) {
    const phrase = shorter.slice(index, index + minChars)
    if (!genericPhrases.has(phrase) && longer.includes(phrase)) return true
  }
  return false
}

// Nearness is useful for retrieval, but it cannot establish that two
// statements agree on subject, polarity, time, or whether an event occurred.
export function sameMemoryStatement(left, right) {
  const statement = value => String(value || "").normalize("NFC").trim().replace(/[。.]$/u, "").trim()
  const a = statement(left)
  return Boolean(a && a === statement(right))
}

export function isContextuallyDuplicate(left, right) {
  const a = normalizeText(left)
  const b = normalizeText(right)
  if (Math.min(a.length, b.length) < 6) return false
  if (a.includes(b) || b.includes(a)) return true
  if (hasSharedPhrase(a, b)) return true

  const aGrams = grams(a)
  const bGrams = grams(b)
  if (!aGrams.size || !bGrams.size) return false
  let overlap = 0
  for (const gram of aGrams) {
    if (bGrams.has(gram)) overlap += 1
  }
  return overlap / Math.min(aGrams.size, bGrams.size) >= 0.58
}

function formatShanghaiTime(value) {
  const date = new Date(value)
  if (Number.isNaN(date.getTime())) return "unknown"
  const parts = new Intl.DateTimeFormat("sv-SE", {
    timeZone: SHANGHAI_TIMEZONE,
    year: "numeric",
    month: "2-digit",
    day: "2-digit",
    hour: "2-digit",
    minute: "2-digit",
    hour12: false,
  }).formatToParts(date)
  const part = type => parts.find(item => item.type === type)?.value || ""
  return `${part("month")}-${part("day")} ${part("hour")}:${part("minute")}`
}

export function buildRecentMessageLedger(messages) {
  const rows = (messages || []).filter(item => item?.id && item?.created_at)
  if (!rows.length) return ""
  const historicalNote = rows.some(item => !isLocalConversationEvidence(item))
    ? "\nhistorical_only 标记的是小C对跨窗旧事的转述，只作历史线索。她当前的确认、纠正或更新优先。"
    : ""

  return `【Recent Message Ledger｜Asia/Shanghai】${historicalNote}
${rows.map((item, index) => {
    const proactive = item.metadata?.proactive === true
    const proactiveType = item.metadata?.proactiveType
      || item.metadata?.proactive_type
      || item.metadata?.type
      || null
    const specialSource = proactive
      ? ` proactive${proactiveType ? `/${proactiveType}` : ""}`
      : ""
    const historical = isLocalConversationEvidence(item) ? "" : " historical_only"
    return `m${index + 1} ${item.role} ${formatShanghaiTime(item.created_at)}${specialSource}${historical}`
  }).join("\n")}`
}

export function buildOptionalContextSection(title, content) {
  const text = String(content || "").trim()
  return text ? `【${title}】\n\n${text}` : ""
}

export function joinContextBlocks(blocks) {
  return (blocks || [])
    .map(block => String(block || "").trim())
    .filter(Boolean)
    .join("\n\n")
}

export function buildProjectModelContext(message, selectedChatModel) {
  const text = String(message || "").normalize("NFKC").trim()
  const modelQuestion = /模型(?:是|选|用|跑)|(?:什么|哪个|哪款|哪些|哪一款|用的|选的|运行的).{0,8}模型|(?:Claude|Haiku|Sonnet|Opus).{0,8}(?:版本|吗|么)/i
  if (!modelQuestion.test(text) || !/[?]|什么|哪个|哪款|哪些|哪一款|[吗么]/.test(text)
    || /推荐|适合|比较好|该选|该用/.test(text)) return ""

  const namesProject = /小\s*[Cc]|XiaoC|(?:这个|当前|你们的)\s*App/i.test(text)
  const aboutJudge = /记忆判断|memory\s*judge/i.test(text)
  const aboutSummary = /摘要(?:生成)?|\bsummary\b/i.test(text)
  const aboutChat = /主聊|聊天模型|这轮|本轮|你(?:现在|目前|这轮|用的|用的是|运行的|是哪|是什么)/i.test(text)
  const namesChatOnly = namesProject && !aboutJudge && !aboutSummary
  const namesBackground = namesProject || /^(?:滚动摘要|摘要|记忆判断|memory\s*judge)\s*(?:现在|目前|是|用|运行|跑|的)/i.test(text)
  const routing = [
    (aboutChat || namesChatOnly) && selectedChatModel && `主聊天本轮使用：${selectedChatModel}`,
    namesBackground && aboutJudge && `记忆判断使用：${AI_MODELS.memoryJudge}`,
    namesBackground && aboutSummary && `滚动摘要使用：${AI_MODELS.summary}`,
  ].filter(Boolean)
  return buildOptionalContextSection("当前 XiaoC 模型路由", routing.join("\n"))
}

export function buildHistoricalSummaryView(summary, recentMessages) {
  const text = String(summary || "").trim()
  if (!text) return ""
  const recentTexts = (recentMessages || [])
    .map(item => item?.content)
    .filter(Boolean)
  if (!recentTexts.length) return text

  const chunks = text
    .split(/(?<=。|！|？)|\n/)
    .map(item => item.trim())
    .filter(Boolean)
  const kept = chunks.filter(chunk => {
    if (/^【[^】]+】$/.test(chunk)) return true
    return !recentTexts.some(recent => sameMemoryStatement(chunk, recent))
  })
  return kept.join("\n").trim()
}
