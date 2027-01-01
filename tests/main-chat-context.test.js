import assert from "node:assert/strict"
import fs from "node:fs"
import {
  buildOptionalContextSection,
  buildProjectModelContext,
  buildHistoricalSummaryView,
  buildRecentMessageLedger,
  joinContextBlocks,
} from "../lib/mainChatContext.js"
import { AI_MODELS } from "../lib/aiConfig.js"
import { MAIN_CHAT_FIXED_RULES } from "../lib/mainChatFixedRules.js"

{
  const model = "fixture/chat-v2"
  for (const message of ["今天冷吗？", "XiaoC 的模型是我选的", "我的论文摘要模型用哪个比较好？", "论文摘要用的哪个模型？", "哪款英文字体适合做模型图？"]) {
    assert.equal(buildProjectModelContext(message, model), "")
  }
  assert.match(buildProjectModelContext("你这轮用的哪个模型？", model), /主聊天本轮使用：fixture\/chat-v2/)
  const judge = buildProjectModelContext("记忆判断用的哪个模型", model)
  assert.ok(judge.includes(AI_MODELS.memoryJudge))
  assert.doesNotMatch(judge, /滚动摘要使用|主聊天本轮使用/)
  const summary = buildProjectModelContext("XiaoC 的滚动摘要用哪个模型？", model)
  assert.ok(summary.includes(AI_MODELS.summary))
  assert.doesNotMatch(summary, /记忆判断使用|主聊天本轮使用/)
  assert.doesNotMatch(MAIN_CHAT_FIXED_RULES, /Haiku 4\.5|正在关注 token 成本/)
  assert.match(MAIN_CHAT_FIXED_RULES, /Wife Observation Diary[\s\S]*深夜树洞/)
}

const recent = [
  {
    id: "assistant-proactive",
    role: "assistant",
    content: "早上好宝宝",
    created_at: "2026-08-26T01:15:00.000Z",
    metadata: { proactive: true, proactiveType: "inactivity_reach_out" },
  },
  {
    id: "user-curry",
    role: "user",
    content: "我做的咖喱牛肉特别好吃",
    created_at: "2026-08-26T03:58:00.000Z",
    metadata: {},
  },
]

{
  const ledger = buildRecentMessageLedger(recent)
  assert.match(ledger, /Recent Message Ledger｜Asia\/Shanghai/)
  assert.match(ledger, /m1 assistant 08-26 09:15 proactive\/inactivity_reach_out/)
  assert.match(ledger, /m2 user 08-26 11:58/)
  assert.match(ledger, /proactive\/inactivity_reach_out/)
  assert.doesNotMatch(ledger, /assistant-proactive|user-curry/)
  assert.doesNotMatch(ledger, /source=conversation|timezone|2026-08-26T/)
  assert.doesNotMatch(ledger, /早上好宝宝/)
  assert.doesNotMatch(ledger, /咖喱牛肉/)
  assert.equal(recent[0].id, "assistant-proactive")
  assert.equal(recent[1].id, "user-curry")
}

{
  assert.equal(buildOptionalContextSection("Summary｜长期摘要", ""), "")
  assert.equal(buildOptionalContextSection("Memory｜相关长期记忆", "  \n"), "")
  assert.equal(
    buildOptionalContextSection("Summary｜长期摘要", "历史内容"),
    "【Summary｜长期摘要】\n\n历史内容"
  )
  assert.equal(joinContextBlocks(["环境", "", null, "  摘要  "]), "环境\n\n摘要")
}

{
  const summary = `【她明确说过】\n她今天做了咖喱牛肉。\n她周五有公司考试。`
  const view = buildHistoricalSummaryView(summary, recent)
  assert.match(view, /咖喱牛肉/)
  assert.doesNotMatch(buildHistoricalSummaryView(summary, [{ content: "她今天做了咖喱牛肉。" }]), /咖喱牛肉/)
  assert.match(view, /公司考试/)
}

{
  const chat = fs.readFileSync("api/chat.js", "utf8")
  assert.match(chat, /content: historicalContent/)
  assert.doesNotMatch(chat, /content: formatTimestampedConversationMessage/)
  assert.match(chat, /buildRecentMessageLedger\(history\)/)
  assert.match(chat, /history: promptHistory/)
  assert.match(chat, /buildDeterministicHistoryEpoch\(/)
  assert.match(chat, /const history = recentSelection\.baselineMessages/)
}

console.log("main chat context tests passed")
