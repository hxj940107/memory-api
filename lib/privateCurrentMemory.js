import { getMemoryAuthorityMode, isOwnedAuthoritativeMode } from "./memoryAuthority.js"

export function isPrivateCurrentMemoryEnabled(env = process.env) {
  return env.XIAOC_PRIVATE_CURRENT_MEMORY_ENABLED === "true"
    && isOwnedAuthoritativeMode(getMemoryAuthorityMode(env))
}

export const PRIVATE_CURRENT_MEMORY_REPLY_RULES = `【当前有效记忆】
使用称呼和其他长期偏好时，以她现在明确表达的意愿、当前有效记忆为准。Recent、Summary、Active Context 和跨窗口引文里的旧称呼、旧规则和旧状态都只代表当时；有冲突时不恢复旧值。没有当前依据时，避免从旧记录猜她现在的偏好。她主动问起旧事时，仍可以用过去时准确回顾。
当轮按她的语气和语境自然回应：明显在气头上发泄时，不生硬执行其中的气话，也不刻意坚持可能加剧矛盾的叫法。有明确、认真的长期要求时当下尊重，即使她正在生气。意图仍不清楚时保持自然，需要时简短确认；不宣称已更改或保存长期记忆。`

export async function loadCurrentPreferenceCatalog(client, userId) {
  const { data, error } = await client.rpc("xiaoc_memory_preference_catalog", { p_user_id: userId })
  if (error) throw error
  if (!/^[a-f0-9]{64}$/.test(data?.version || "") || !Array.isArray(data.items)) {
    throw new Error("PREFERENCE_CATALOG_INVALID")
  }
  return data
}

export function formatCurrentAddressPreferences(preferences) {
  const labels = {
    address_user: "小C怎么称呼她",
    address_companion: "她怎么称呼小C",
  }
  const lines = Object.entries(labels).flatMap(([slot, label]) => {
    const value = preferences?.[slot]
    if (!value) return []
    if (value.state === "active" && typeof value.content === "string" && value.content.length <= 320) {
      return [`${label}：${JSON.stringify(value.content)}`]
    }
    return [`${label}：当前无可用设定；自然接话，暂不沿用历史称呼。`]
  })
  return lines.length
    ? `【已核验的当前称呼】\n下列方向的当前设定优先于 Core、关系示例与历史。她本轮明确的意愿优先，平时自然使用，无需复述此处。\n${lines.join("\n")}`
    : ""
}
