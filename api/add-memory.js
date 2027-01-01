import { privateErrorFields } from "../lib/privateDiagnostics.js"
import { createClient } from "@supabase/supabase-js"
import { judgeMemory } from "../lib/memoryJudge.js"
import { requireRequestIdentity } from "../lib/requestIdentity.js"

const supabase = createClient(
  process.env.SUPABASE_URL,
  process.env.SUPABASE_SERVICE_ROLE_KEY
)

export default async function handler(req, res) {
  if (!await requireRequestIdentity(req, res)) return

  if (req.method !== "POST") {
    return res.status(405).end()
  }

  const { user_id, content } = req.body

  const result = await judgeMemory(content, { usagePurpose: "legacy_add_memory_judge" })

  if (!result.save) {
    return res.json({
      saved: false
    })
  }

  const { data: existed } = await supabase
    .from("memories")
    .select("id")
    .eq("user_id", user_id)
    .eq("content", result.content)
    .limit(1)

  if (existed?.length) {
    return res.json({
      saved: false,
      reason: "duplicate"
    })
  }

  const { error } = await supabase
    .from("memories")
    .insert({
      user_id,
      content: result.content,
      metadata: {
        role: "memory",
        source: "ai",
        importance: "high"
      }
    })

  if (error) {
    console.error(privateErrorFields(error))
    return res.status(500).json({
      saved: false,
      error: "add_memory_request_failed"
    })
  }

  return res.json({
    saved: true,
    memory: result.content
  })

}
