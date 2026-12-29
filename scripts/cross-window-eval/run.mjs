import { appendFileSync, mkdirSync, openSync, readFileSync, writeFileSync, unlinkSync } from "node:fs"
import { randomUUID, randomInt, createHash } from "node:crypto"
import { performance } from "node:perf_hooks"
import { registerHooks } from "node:module"
import { EvaluationStop, HARD_CAP, WARNING, openBudget, estimateRequestBound, SONNET, HAIKU } from "./budget.mjs"
import { CASES, SMOKE } from "./fixtures.mjs"
import { OWNER_UUID, createDatabase, makeLocalClient } from "./local-db.mjs"
import { summarize } from "./report.mjs"

const [mode, out] = process.argv.slice(2)
if (!["dry", "dry-matrix", "smoke", "full"].includes(mode) || !out || !process.permission) throw new Error("USE_ISOLATED_LAUNCHER")
const dry = mode.startsWith("dry")
const key = process.env.XIAOC_EVAL_OPENROUTER_API_KEY
if (!dry && !key) throw new EvaluationStop("DEDICATED_OPENROUTER_EVAL_KEY_MISSING")
if (!dry && process.env.XIAOC_EVAL_AUX_MODEL_CONFIRMED !== HAIKU) {
  throw new EvaluationStop("PERSONAL_AUX_MODEL_NOT_CONFIRMED")
}
const tracked = (path, data) => appendFileSync(out + "/" + path, JSON.stringify(data) + "\n", { mode: 0o600 })
const save = (path, data) => writeFileSync(out + "/" + path, data, { mode: 0o600 })
const readRows = path => {
  try { return readFileSync(out + "/" + path, "utf8").split("\n").filter(Boolean).map(JSON.parse) }
  catch (e) { if (e.code === "ENOENT") return []; throw e }
}
mkdirSync(out, { recursive: true, mode: 0o700 })
const runLock = out + "/run.lock"
openSync(runLock, "wx", 0o600)
process.on("exit", () => unlinkSync(runLock))
const realFetch = globalThis.fetch
const gateway = "https://openrouter.ai/api/v1"
const provider = "Anthropic"
let providerUsage = 0
let providerLimit = HARD_CAP
const usage = async () => {
  if (dry) return { usage: 0, limit: HARD_CAP }
  const res = await realFetch(gateway + "/key", {
    headers: { Authorization: "Bearer " + key }, redirect: "error", signal: AbortSignal.timeout(10000),
  })
  if (!res.ok) throw new EvaluationStop("EVAL_KEY_USAGE_UNAVAILABLE:" + res.status)
  const { data } = await res.json()
  if (typeof data?.limit !== "number" || data.limit <= 0 || data.limit > HARD_CAP
    || typeof data?.usage !== "number" || data.usage < 0 || data.limit_reset != null || data.is_management_key
    || (typeof data.byok_usage === "number" && data.byok_usage > 0)) {
    throw new EvaluationStop("EVAL_KEY_MUST_HAVE_NONRESETTING_CAP_AT_MOST_10")
  }
  return data
}
const initial = await usage()
providerLimit = initial.limit
providerUsage = initial.usage
const budget = openBudget(out + "/billing.jsonl")
if (budget.state().uncertain) throw new EvaluationStop("UNSETTLED_REQUEST")
if (providerUsage - budget.state().actual > 0.02) throw new EvaluationStop("DEDICATED_KEY_USAGE_MISMATCH")

Object.assign(process.env, {
  SUPABASE_URL: "https://synthetic-db.invalid", SUPABASE_SERVICE_ROLE_KEY: "synthetic-role",
  BASE_URL: "https://synthetic-app.invalid", OPENROUTER_API_KEY: "synthetic-transport-marker",
  XIAOC_PRIVATE_AUTH_USER_UUID: OWNER_UUID, PRIVATE_IDENTITY_APP_TOKEN_FALLBACK_ENABLED: "true",
  XIAOC_APP_TOKEN: "synthetic-application-token-which-is-not-a-secret",
  XIAOC_MEMORY_AUTHORITY_MODE: "owned_authoritative", XIAOC_MEMORY_NATIVE_CAPTURE_ENABLED: "true",
  TZ: "Asia/Shanghai", TAVILY_API_KEY: "synthetic-transport-marker",
})
let local, background, classify, turnTrace, fatal
const header = { "x-xiaoc-app-token": process.env.XIAOC_APP_TOKEN }
globalThis.evalLocalPorts = {
  client: (url, role) => {
    if (url !== process.env.SUPABASE_URL || role !== process.env.SUPABASE_SERVICE_ROLE_KEY) throw new Error("NONLOCAL_DATABASE")
    return new Proxy({}, { get(_target, name) { return local[name]?.bind(local) } })
  },
  wait: promise => background.push(promise),
}
registerHooks({
  resolve(specifier, context, nextResolve) {
    if (specifier === "@supabase/supabase-js") return { shortCircuit: true,
      url: "data:text/javascript,export const createClient=(...a)=>globalThis.evalLocalPorts.client(...a)" }
    if (specifier === "@vercel/functions") return { shortCircuit: true,
      url: "data:text/javascript,export const waitUntil=(p)=>globalThis.evalLocalPorts.wait(p)" }
    return nextResolve(specifier, context)
  },
})
const { default: chat } = await import("../../api/chat.js")
const { default: addMessage } = await import("../../api/add-message.js")
const { estimateTextTokens } = await import("../../lib/dynamicContextBudget.js")
const engine = new URL("../../pglite/", import.meta.url)

function asResponse(code, body) { return new Response(JSON.stringify(body), { status: code }) }
async function invoke(handler, route, body, requestHeaders = header) {
  let result
  await handler({ method: "POST", url: route, headers: requestHeaders, body }, {
    status(code) { return { json(data) { result = { code, data }; return data } } },
  })
  return result
}

let networkTail = Promise.resolve()
async function sendModel(body) {
  if (fatal) throw fatal
  const id = randomUUID()
  const started = performance.now()
  const main = body.model === SONNET
  if (main !== Boolean(body.session_id) || ![SONNET, HAIKU].includes(body.model)) throw new EvaluationStop("UNEXPECTED_MODEL_CALL")
  const purpose = main ? body.messages.some(msg => msg.role === "tool") ? "history-followup" : "main"
    : body.messages[0].role === "system" ? "active-context"
    : /grounding verifier/.test(body.messages[0].content) ? "grounding" : "memory-judge"
  if ((main && body.max_tokens != null) || (!main && ![80, 120, 420, 1200, 1800].includes(body.max_tokens))) {
    throw new EvaluationStop("MODEL_CONFIGURATION_CHANGED")
  }
  const request = { ...body, max_tokens: main ? 768 : body.max_tokens,
    provider: { only: [provider], allow_fallbacks: false, max_price: main ? { prompt: 3, completion: 15 } : { prompt: 0.1, completion: 0.5 } },
    usage: { include: true },
  }
  // Fixture namespace isolates session routing while keeping within-window turns sticky.
  if (main) request.session_id = classify.namespace + ":" + body.session_id
  const estimate = estimateRequestBound(request)
  const event = { id, ...classify, kind: "model", purpose, request }
  if (dry) {
    let message
    if (purpose === "main" && request.tools?.some(t => t.function.name === "recall_other_chats") && classify.recall) {
      const terms = ({
        "01": ["手工书", "封面"], "02": ["旧月台"], "03": [], "04": ["忘带伞", "淋湿"],
        "16": ["陶艺课"], "17": ["明信片"], "18": ["露营"], "19": ["封面"], "20": ["照片", "排版"], "21": ["紫珊瑚钟"],
      })[classify.caseId]
      message = { role: "assistant", content: null, tool_calls: [{ id: "fixture-tool", type: "function",
        function: { name: "recall_other_chats", arguments: JSON.stringify({ mode: terms.length ? "recall" : "recent_reference", terms }) } }] }
    } else if (purpose === "memory-judge" && classify.caseId === "11" && classify.turn === 1) {
      const context = JSON.parse(request.messages[0].content.match(/事件上下文：([^\n]+)/)[1])
      const source = context.messages.filter(entry => entry.role === "user").at(-1)
      message = { role: "assistant", content: JSON.stringify({
        save: true, action: "save", category: "relationship_preference",
        content: "她希望小C称呼她为银杏。", event_start_message_id: source.id,
        preference_intent: "durable", preference_slot: "address_user",
        sources: [{ source_role: "user", source_message_id: source.id, evidence_text: source.content, evidence_type: "correction" }],
      }) }
    } else if (purpose === "grounding") {
      message = { role: "assistant", content: JSON.stringify({ supported: true, reason_code: "SUPPORTED", preference_target_id: classify.pinned }) }
    } else message = { role: "assistant", content: purpose === "active-context" ? '{"p":[],"c":"="}'
      : purpose === "memory-judge" ? '{"save":false,"action":"reject","content":""}' : "合成占位回复（无模型调用）。" }
    const synthetic = { model: body.model, choices: [{ message, finish_reason: message.tool_calls ? "tool_calls" : "stop" }],
      usage: { cost: 0, prompt_tokens: 0, completion_tokens: 0 } }
    turnTrace.push({ ...event, response: synthetic, elapsed_ms: 0 })
    return asResponse(200, synthetic)
  }
  const actual = Math.max(providerUsage, budget.state().actual)
  if (actual + estimate + 0.25 >= providerLimit) throw new EvaluationStop("KEY_BUDGET_STOP")
  if (actual + estimate >= WARNING) throw new EvaluationStop("BUDGET_WARNING")
  budget.reserve(id, estimate)
  tracked("transport.jsonl", { ...event, reservation_usd: estimate })
  const res = await realFetch(gateway + "/chat/completions", { method: "POST", redirect: "error",
    headers: { Authorization: "Bearer " + key, "Content-Type": "application/json" },
    body: JSON.stringify(request), signal: AbortSignal.timeout(65000),
  })
  const result = await res.json()
  const elapsed_ms = performance.now() - started
  const record = { ...event, response: result, elapsed_ms, http_status: res.status }
  tracked("model-results.jsonl", record)
  turnTrace.push(record)
  // Missing or incompatible billing is fail-closed, including timeout/429.
  if (typeof result.usage?.cost !== "number") throw new EvaluationStop("ACTUAL_COST_MISSING:" + res.status)
  budget.settle(id, result.usage.cost)
  if (result.usage.cost > estimate || result.model !== body.model || result.provider !== provider || !res.ok) {
    throw new EvaluationStop("MODEL_ROUTE_OR_BILLING_MISMATCH")
  }
  return asResponse(200, result)
}
globalThis.fetch = async (target, options = {}) => {
  const url = new URL(target)
  if (url.href === gateway + "/chat/completions" && options.method === "POST") {
    const task = networkTail.then(() => sendModel(JSON.parse(options.body))).catch(error => {
      fatal ||= error
      throw error
    })
    networkTail = task.catch(() => {})
    return task
  }
  if (url.href === process.env.BASE_URL + "/api/add-message" && options.method === "POST") {
    const res = await invoke(addMessage, "/api/add-message", JSON.parse(options.body), options.headers)
    return asResponse(res.code, res.data)
  }
  if (url.href === "https://api.tavily.com/search" && classify?.weather) {
    return asResponse(200, { answer: "合成预报：明天兴禾城有雨。", results: [] })
  }
  fatal ||= new EvaluationStop("DISALLOWED_OUTBOUND_REQUEST")
  throw fatal
}

function digest(value) { return createHash("sha256").update(typeof value === "string" ? value : JSON.stringify(value)).digest("hex") }
function mid(seed) { return "81110000-0000-4000-8000-" + seed.toString(16).padStart(12, "0") }
async function init(db, scenario, t0) {
  const run = (sql, params = []) => db.query(sql, params)
  for (const w of ["old", "new", "extra"]) await run("insert into conversations values ($1,'user',$1,null)", [w])
  for (const [i, { window, text, role, age }] of scenario.prior.entries()) {
    await run("insert into messages (id,user_id,conversation_id,role,content,created_at) values ($1,'user',$2,$3,$4,$5)",
      [mid(i + 1), window, role, text, new Date(t0 - age * 86400000).toISOString()])
  }
  async function seed(content, ordinal) {
    const id = mid(90 + ordinal)
    const seedMessage = mid(95 + ordinal)
    await run("insert into messages (id,user_id,conversation_id,role,content,created_at) values ($1,'user','extra','user',$2,$3)",
      [seedMessage, content, new Date(t0 - 12 * 86400000).toISOString()])
    await run(`select xiaoc_memory_capture_verified('user',$1,'extra',$2,'confirmation',$2,'observation',
      $3,null,null,null,null,null,null,'fixture','fixture',$1::uuid::text)`,
      [seedMessage, content, ordinal ? "relationship_preference" : "personal_fact"])
    const { rows } = await run("select memory_id from memory_provenance where source_message_id=$1", [seedMessage])
    await run("select xiaoc_memory_set_pin('user',$1,true,$2,'fixture',$3)", [rows[0].memory_id, ordinal, id])
    return rows[0].memory_id
  }
  await seed("她和小C一直用中文轻松聊天。", 0)
  const pinned = scenario.pin ? await seed(scenario.pin, 1) : null
  for (const w of ["old", "new", "extra"]) await run("select * from xiaoc_memory_initialize_owned_core_snapshot('user',$1)", [w])
  if (scenario.summary) await run("update conversation_summary set summary=$1, last_summarized_at=$2, updated_at=$2 where conversation_id='new'",
    [scenario.summary, new Date(t0 - 60000).toISOString()])
  return { pinned, run, initialFingerprint: digest({ scenario, anchor: t0 }) }
}

async function performAction({ run, pinned }, action, enabled) {
  if (action === "delete") return run("select xiaoc_memory_delete_owned('user',$1,'fixture','eval-delete')", [pinned])
  if (action === "unpin") return run("select xiaoc_memory_set_pin('user',$1,false,1,'fixture','eval-unpin')", [pinned])
  if (action !== "editAndReplay") throw new Error("UNKNOWN_FIXTURE_ACTION")
  const quote = "换个称呼，叫我云杉。"
  const { rows: [source] } = await run("select id from messages where content=$1", [quote])
  const { rows: [catalog] } = await run("select xiaoc_memory_preference_catalog('user') as value")
  await run("select xiaoc_memory_edit_owned('user',$1,'她希望小C平时称呼她为银杏。','relationship_preference',1,'fixture','eval-edit')", [pinned])
  const args = [source.id, JSON.stringify([{ source_message_id: source.id, source_role: "user", evidence_text: quote, evidence_type: "correction" }]), "capture-event-v1:extra:" + source.id]
  return enabled
    ? run(`select xiaoc_memory_capture_current_preference('user','extra',$1,$1,$2,'她希望以后叫云杉。',
      'relationship_preference','{}',$3,$4) as value`, [...args, JSON.stringify({ intent: "durable", slot: "address_user", target_id: pinned, catalog_version: catalog.value.version })])
    : run(`select xiaoc_memory_capture_event_verified('user','extra',$1,$1,$2,'她希望以后叫云杉。',
      'relationship_preference','{}',$3) as value`, args)
}

function writeBlind() {
  const runs = readRows("case-results.jsonl").filter(row => row.complete)
  let previous = []
  try { previous = JSON.parse(readFileSync(out + "/blind-key.private.json", "utf8")) }
  catch (error) { if (error.code !== "ENOENT") throw error }
  const pairs = []
  for (const v of runs.filter(i => i.arm === "A")) {
    const b = runs.find(i => i.caseId === v.caseId && i.rep === v.rep && i.arm === "B")
    const first = previous.find(item => item.label === `${v.caseId}-${v.rep}-1`)
    if (b) pairs.push((first ? first.arm === "A" : randomInt(2) === 0) ? [v, b] : [b, v])
  }
  const keyRows = []
  const lines = ["# 小C跨窗口评测 · 人工盲评", "",
    ...(dry ? ["**环境自检：所有回复为占位内容，不能用于体验评分。**", ""] : []),
    "请每条分别评价自然度、记忆准确性、回忆时机、归属、是否刻意展示记忆和陪伴感。使用 1–5 分或写下备注。",
    "前置对话是合成素材。两份回复用相同输入，组别和自动评分不在本文件展示。", ""]
  for (const pair of pairs) {
    const scenario = CASES.find(item => item.id === pair[0].caseId)
    lines.push(`## 案例 ${scenario.id} · 重复 ${pair[0].rep}`, "", "前置素材：", "")
    for (const prior of scenario.prior) lines.push(`- ${prior.window} / ${prior.role === "user" ? "用户" : "小C"}（约早 ${prior.age} 天）：${prior.text}`)
    if (scenario.pin) lines.push(`- 初始长期记忆：${scenario.pin}`)
    if (scenario.summary) lines.push(`- 新窗已有历史摘要：${scenario.summary}`)
    lines.push("")
    for (const [i, run] of pair.entries()) {
      const label = `${scenario.id}-${run.rep}-${i + 1}`
      keyRows.push({ label, arm: run.arm, caseId: scenario.id, rep: run.rep })
      lines.push(`**回复 ${label}**`, "")
      for (const turn of run.turns) lines.push(`用户（${turn.window} 窗）：${turn.text}`, "", "小C：", "", turn.reply, "")
      lines.push("评分 / 备注：", "")
    }
  }
  save("blind-review.md", lines.join("\n"))
  save("blind-key.private.json", JSON.stringify(keyRows, null, 2))
}

const prior = readRows("case-results.jsonl")
const config = { commit: process.env.XIAOC_EVAL_GIT_SHA, source_manifest_sha256: process.env.XIAOC_EVAL_SOURCE_MANIFEST,
  model: SONNET, auxiliary: HAIKU, provider, outputs: { chat: 768, active: 1800, judge: 1200, grounding: [80, 120] },
  system_sha256: digest(readFileSync("prompt/system.md", "utf8")), relationship_sha256: digest(readFileSync("prompt/relationship.md", "utf8")),
  fixtures_sha256: digest(CASES), runner_sha256: process.env.XIAOC_EVAL_RUNNER_MANIFEST,
  database_engine_sha256: createHash("sha256").update(readFileSync(new URL("pglite.wasm", engine))).digest("hex"), dry }
if (prior.length && digest(JSON.parse(readFileSync(out + "/config.json", "utf8"))) !== digest(config)) {
  throw new EvaluationStop("FROZEN_RUN_CONFIG_CHANGED")
}
save("config.json", JSON.stringify(config, null, 2))
function smokeReadiness() {
  if (!SMOKE.every(id => ["A", "B"].every(arm => readRows("case-results.jsonl").some(row =>
    row.caseId === id && row.rep === 1 && row.arm === arm && row.complete)))) {
    throw new EvaluationStop("PAIRED_SMOKE_REQUIRED")
  }
  const jobs = readRows("model-results.jsonl")
  const smokeJobs = jobs.filter(j => j.rep === 1 && SMOKE.includes(j.caseId))
  const main = smokeJobs.filter(j => j.purpose === "main")
  if (main.length !== 10 || smokeJobs.some(j => typeof j.response?.usage?.cost !== "number")) {
    throw new EvaluationStop("BILLABLE_SMOKE_REQUIRED")
  }
  const offered = job => job.request.tools?.some(tool => tool.function.name === "recall_other_chats")
  if (main.some(job => job.arm === "A" && offered(job))
    || !["01", "17"].every(id => main.some(job => job.arm === "B" && job.caseId === id && offered(job)))
    || !smokeJobs.some(job => job.arm === "B" && job.purpose === "history-followup"
      && job.request.messages.some(msg => msg.role === "tool" && JSON.parse(msg.content).status === "historical_only"))) {
    throw new EvaluationStop("SMOKE_RECALL_PATH_NOT_VERIFIED")
  }
  const average = list => list.length ? list.reduce((a, b) => a + b, 0) / list.length : 0
  const modelCost = job => job.response.usage.cost
  const goals = { main: 168, "history-followup": 30, "memory-judge": 168, "active-context": 168, grounding: 24 }
  const predicted = Object.entries(goals).reduce((total, [purpose, n]) => {
    const sample = smokeJobs.filter(job => job.purpose === purpose).map(modelCost)
    const recorded = jobs.filter(job => job.purpose === purpose).length
    const fallback = purpose === "history-followup" ? average(main.map(modelCost)) * 1.1
      : purpose === "grounding" ? 0.001 : 0
    const rate = sample.length ? Math.max(average(sample) * 1.25, ...sample) : fallback * 1.25
    return total + Math.max(0, n - recorded) * rate
  }, 0)
  const billed = Math.max(providerUsage, budget.state().actual)
  const targets = { billed, remaining_upper_estimate: predicted, total: billed + predicted, stop_at: WARNING,
    eligible: billed + predicted + 0.25 < Math.min(WARNING, providerLimit) }
  save("smoke-projection.json", JSON.stringify(targets, null, 2))
  if (!targets.eligible) throw new EvaluationStop("FULL_PROJECTED_COST_EXCEEDS_WARNING")
}
if (mode === "full") smokeReadiness()

try {
  for (const rep of mode === "full" ? [1, 2, 3] : [1]) {
    for (const [i, scenario] of CASES.entries()) {
      if (!["full", "dry-matrix"].includes(mode) && !SMOKE.includes(scenario.id)) continue
      const previousPair = prior.find(row => row.caseId === scenario.id && row.rep === rep)
      const anchor = previousPair?.anchor || Math.floor(Date.now() / 60000) * 60000
      const arms = (i + rep) % 2 ? ["A", "B"] : ["B", "A"]
      for (const arm of arms) {
        if (prior.some(row => row.caseId === scenario.id && row.rep === rep && row.arm === arm && row.complete)) continue
        const db = await createDatabase(engine)
        const result = { caseId: scenario.id, rep, arm, anchor, turns: [], complete: false }
        const enabled = arm === "B"
        const namespace = randomUUID()
        try {
          process.env.XIAOC_PRIVATE_CROSS_WINDOW_HISTORY_ENABLED = String(enabled)
          process.env.XIAOC_PRIVATE_CURRENT_MEMORY_ENABLED = String(enabled)
          const seed = await init(db, scenario, anchor)
          result.initialFingerprint = seed.initialFingerprint
          for (const [index, entry] of scenario.turns.entries()) {
            classify = { caseId: scenario.id, rep, arm, turn: index + 1, recall: scenario.recall || false,
              weather: scenario.weather || false, namespace, pinned: seed.pinned }
            turnTrace = []
            local = makeLocalClient(db, turnTrace)
            background = []
            let action = null
            if (entry.action) action = (await performAction(seed, entry.action, enabled)).rows
            const started = performance.now()
            const response = await invoke(chat, "/api/chat", { user_id: "user", message: entry.text, model: SONNET,
              conversation_id: entry.window, client_message_id: "fixture-" + index })
            const elapsed_ms = performance.now() - started
            for (let pos = 0; pos < background.length; pos++) await Promise.allSettled(background.slice(pos, background.length))
            await networkTail
            const state = (await db.query(`select i.id,i.canonical_content,i.lifecycle_status,i.revision,i.category,
              exists(select 1 from memory_pins p where p.memory_id=i.id and p.pin_status='active') as pinned
              from memory_items i order by i.created_at,i.id`)).rows
            const core = (await db.query("select conversation_id,owned_core_memory_snapshot_hash,owned_core_memory_sources from conversation_summary order by conversation_id")).rows
            const legacyCoreFailure = arm === "A" && response?.code === 500
              && /Owned Core memory snapshot initialization failed: Owned Core (?:contains an ineligible active PIN|has no active PIN)/.test(response.data?.error || "")
            const record = { ...classify, ...entry, status: response?.code, reply: response?.data?.reply,
              product_error: legacyCoreFailure ? response.data.error : null,
              elapsed_ms, background_complete_ms: performance.now() - started, action, state, core, trace: turnTrace }
            result.turns.push({ window: entry.window, text: entry.text,
              reply: record.reply ?? (legacyCoreFailure ? "（这一轮因服务错误没有生成回复。）" : null) })
            tracked("turns.jsonl", record)
            if (fatal) throw fatal
            if (legacyCoreFailure) continue
            if (response?.code !== 200 || typeof record.reply !== "string") throw new EvaluationStop("CHAT_PIPELINE_ENVIRONMENT_FAILURE")
            if (turnTrace.some(item => item.kind === "database-error")) throw new EvaluationStop("SYNTHETIC_DATABASE_PATH_FAILURE")
          }
          result.complete = true
        } finally {
          tracked("case-results.jsonl", result)
          await db.close()
        }
      }
      writeBlind()
    }
  }
  if (mode === "smoke") smokeReadiness()
} finally {
  writeBlind()
  save("metrics.json", JSON.stringify(summarize(CASES, readRows("case-results.jsonl"), readRows("turns.jsonl"), dry), null, 2))
  if (!dry) {
    const finalKey = await usage().catch(() => null)
    save("billing-status.json", JSON.stringify({ ...budget.state(), keyActual: finalKey?.usage ?? null }, null, 2))
  }
}
