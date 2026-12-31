import { normalizeAssistantOutput } from "./assistantOutput.js"
import { isLocalConversationEvidence } from "./conversationEvidence.js"

const CONTACT_SOURCES = {
  inactivity_reach_out: "自然靠近",
  proactive_attention_wakeup: "事件回访",
  weather_shadow_check: "天气关心",
  moment_private_follow_up: "朋友圈私聊",
  plan_follow_up: "计划回访",
}
const LOCAL_TIME = new Intl.DateTimeFormat("sv-SE", {
  timeZone: "Asia/Shanghai", year: "numeric", month: "2-digit", day: "2-digit", hour: "2-digit", minute: "2-digit",
})
const CONTACT_BOUNDARY = new Set(["user_advanced", "contact_advanced", "stale"])
const HISTORY_CHARS = 620

export async function readRecentProactiveContacts(client, userId) {
  const { data, error } = await client.rpc("xiaoc_read_proactive_contacts", { p_user_id: userId })
  if (error) throw error
  if (!Array.isArray(data?.contacts) || !Object.hasOwn(data, "latest_user_id") || !Object.hasOwn(data, "latest_contact_id")) {
    throw new Error("PROACTIVE_CONTACT_SNAPSHOT_INVALID")
  }
  return data
}

// Cooldown needs only the latest eligible send, with no private text egress.
export async function readLatestProactiveContact(client, userId, { since, excludeTaskId }) {
  let query = client.from("messages").select("id,created_at").eq("user_id", userId)
    .eq("role", "assistant").contains("metadata", { proactive: true }).gte("created_at", since)
  if (/^\d+$/.test(String(excludeTaskId ?? ""))) {
    query = query.or(`metadata->>proactiveTaskId.is.null,metadata->>proactiveTaskId.neq.${excludeTaskId}`)
  }
  const { data, error } = await query.order("created_at", { ascending: false })
    .order("id", { ascending: false }).limit(1).maybeSingle()
  if (error) throw error
  return data
}

function compact(value, limit) {
  return String(value || "").replace(/\s+/gu, " ").trim().slice(0, limit)
}

export function formatProactiveContactHistory(snapshot) {
  const contacts = snapshot?.contacts || []
  if (!contacts.length) return ""
  const rows = []
  let used = 0
  for (const contact of contacts) {
    const time = new Date(contact.created_at)
    if (!Number.isFinite(time.getTime())) continue
    const source = Object.hasOwn(CONTACT_SOURCES, contact.source) ? CONTACT_SOURCES[contact.source] : "主动私聊"
    const response = contact.response === "same_window" ? "她后来在同窗发过消息"
      : contact.response === "other_window" ? "她后来在其他窗口发过消息"
        : "之后未见她发消息"
    const safe = isLocalConversationEvidence(contact)
    const expression = safe ? compact(normalizeAssistantOutput(contact), 90) : ""
    const intent = safe ? compact(contact.intent, 40) : ""
    const row = `- ${LOCAL_TIME.format(time)}｜${source}｜${response}${intent ? `｜当时动机：${intent}` : ""}${expression ? `｜我发过：${expression}` : ""}`
    if (used + row.length + 1 > HISTORY_CHARS) break
    rows.push(row)
    used += row.length + 1
  }
  if (!rows.length) return ""
  const unanswered = contacts.findIndex(contact => contact.response !== "no_later_user_message")
  const count = unanswered < 0 ? contacts.length : unanswered
  const silence = count ? `最近${unanswered < 0 ? "可见的" : "连续"}${count}次联系后未见她发消息。` : ""
  return `【我近期实际发过的主动联系｜上海时间】\n${silence}这些是我的既往表达，供自然延续关系。发过消息不等于她回应了某一句，沉默也不说明她的感受。\n${rows.join("\n")}`
}

export function isProactiveContactBoundary(error) {
  return CONTACT_BOUNDARY.has(error?.contactStatus)
}

export function isUnknownProactiveDelivery(error) {
  return error?.code === "PROACTIVE_CONTACT_OUTCOME_UNKNOWN"
}

function unknownDelivery() {
  return Object.assign(new Error("proactive_contact_outcome_unknown"), { code: "PROACTIVE_CONTACT_OUTCOME_UNKNOWN" })
}

export async function commitProactiveContact(client, { userId, source, id, claimedAt, snapshot,
  conversationId, content, metadata = {}, deliveryTaskId = null }) {
  if (!snapshot || !Object.hasOwn(snapshot, "latest_user_id") || !Object.hasOwn(snapshot, "latest_contact_id")) {
    throw new Error("PROACTIVE_CONTACT_SNAPSHOT_INVALID")
  }
  let result
  try {
    result = await client.rpc("xiaoc_commit_proactive_contact", {
      p_user_id: userId, p_source: source, p_work_id: id, p_claimed_at: claimedAt,
      p_before_user: snapshot.latest_user_id, p_before_contact: snapshot.latest_contact_id,
      p_conversation_id: conversationId, p_content: content, p_metadata: metadata, p_delivery_task_id: deliveryTaskId,
    })
  } catch {
    throw unknownDelivery()
  }
  if (result.error) {
    // PostgreSQL errors and a missing RPC are explicit rejections. Transport
    // failures can occur after the transaction commits and must not resend.
    if (/^[0-9A-Z]{5}$/.test(result.error.code || "") || result.error.code === "PGRST202") throw result.error
    throw unknownDelivery()
  }
  const receipt = result.data
  if (CONTACT_BOUNDARY.has(receipt?.status)) {
    throw Object.assign(new Error("proactive_contact_changed"), { code: "PROACTIVE_CONTACT_CHANGED", contactStatus: receipt.status })
  }
  if (!["applied", "already_applied"].includes(receipt?.status) || !receipt.id) throw unknownDelivery()
  return receipt
}
