import assert from "node:assert/strict"
import { mkdirSync, mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs"
import { registerHooks } from "node:module"
import { tmpdir } from "node:os"
import { join, resolve } from "node:path"
import { pathToFileURL } from "node:url"
import test from "node:test"
import { createDatabase, makeLocalClient, OWNER_UUID } from "../cross-window-eval/local-db.mjs"

const engine = process.env.XIAOC_PRIVATE_TEST_PGLITE_PACKAGE || process.env.XIAOC_TEST_PGLITE_DIR
assert.ok(engine, "Set XIAOC_TEST_PGLITE_DIR to a local PGlite package")
const root = process.cwd()
const db = await createDatabase(pathToFileURL(resolve(engine, "dist") + "/"))
for (const name of ["supabase_xiaoc_dialogue_consistency.sql", "supabase_private_chat_turns.sql"]) {
  await db.exec(readFileSync(name, "utf8"))
}

const isolated = mkdtempSync(join(tmpdir(), "xiaoc-private-turn-handler-"))
mkdirSync(join(isolated, "prompt"))
writeFileSync(join(isolated, "prompt", "system.md"), "Synthetic test persona.")
writeFileSync(join(isolated, "prompt", "relationship.md"), "Synthetic test relationship.")
process.chdir(isolated)
const token = "synthetic-private-app-token-for-local-testing"
Object.assign(process.env, {
  SUPABASE_URL: "https://synthetic-db.invalid",
  SUPABASE_SERVICE_ROLE_KEY: "synthetic-service",
  XIAOC_PRIVATE_AUTH_USER_UUID: OWNER_UUID,
  PRIVATE_IDENTITY_APP_TOKEN_FALLBACK_ENABLED: "true",
  XIAOC_APP_TOKEN: token,
  XIAOC_MEMORY_AUTHORITY_MODE: "owned_authoritative",
  XIAOC_PRIVATE_CURRENT_MEMORY_ENABLED: "true",
  OPENROUTER_API_KEY: "synthetic-provider",
  BASE_URL: "https://synthetic-app.invalid",
})
let injectPreflightFailure = false
const client = makeLocalClient(db, [])
const background = []
const logs = []
const realConsole = globalThis.console
globalThis.console = { log: (...args) => logs.push(args), warn: (...args) => logs.push(args), error: (...args) => logs.push(args) }
globalThis.privateTurnTest = {
  client(url, key) {
    assert.equal(url, process.env.SUPABASE_URL)
    assert.equal(key, process.env.SUPABASE_SERVICE_ROLE_KEY)
    return {
      from: client.from,
      rpc(name, args) {
        if (name === "xiaoc_read_chat_memory_state" && injectPreflightFailure) {
          injectPreflightFailure = false
          return Promise.resolve({ error: { code: "PGRST202", message: "PRIVATE_MARKER" } })
        }
        return client.rpc(name, args)
      },
    }
  },
  wait(promise) { background.push(promise) },
}
const hooks = registerHooks({
  resolve(specifier, context, next) {
    if (specifier === "@supabase/supabase-js") return { shortCircuit: true,
      url: "data:text/javascript,export const createClient=(...args)=>globalThis.privateTurnTest.client(...args)" }
    if (specifier === "@vercel/functions") return { shortCircuit: true,
      url: "data:text/javascript,export const waitUntil=(promise)=>globalThis.privateTurnTest.wait(promise)" }
    return next(specifier, context)
  },
})
const originalFetch = globalThis.fetch
let main = async () => success()
let mainCalls = 0
const unexpected = []
const success = () => Response.json({
  choices: [{ message: { content: "Synthetic reply" }, finish_reason: "stop" }],
  usage: { prompt_tokens: 0, completion_tokens: 0, cost: 0 },
})
globalThis.fetch = async (url, init) => {
  if (url !== "https://openrouter.ai/api/v1/chat/completions") {
    unexpected.push(String(url))
    throw new Error("Unmocked network request")
  }
  const body = JSON.parse(init.body)
  if (body.session_id) {
    mainCalls += 1
    return main(body)
  }
  return Response.json({ choices: [{ message: { content: '{"c":"=","p":[]}' }, finish_reason: "stop" }] })
}
const { default: handler } = await import("../../api/chat.js")
test.after(async () => {
  await Promise.allSettled(background)
  globalThis.fetch = originalFetch
  globalThis.console = realConsole
  hooks.deregister()
  delete globalThis.privateTurnTest
  process.chdir(root)
  await db.close()
  rmSync(isolated, { recursive: true, force: true })
  assert.deepEqual(unexpected, [])
  assert.doesNotMatch(JSON.stringify(logs), /PRIVATE_MARKER/)
})

async function invoke(id, action = "send", extra = {}, headers = { "x-xiaoc-app-token": token }) {
  const params = { user_id: "user", conversation_id: "thread-" + id, client_message_id: id, action,
    ...(action === "send" ? { message: "Synthetic question." } : {}), ...extra }
  const method = action === "turn_status" ? "GET" : "POST"
  let response
  await handler({ method, headers, url: "/api/chat", ...(method === "GET" ? { query: params } : { body: params }) }, {
    status(code) { return { json(body) { response = { code, body }; return body } } },
  })
  return response
}

test("parallel submit, status probe and replay use one completion and stable IDs", async () => {
  const entered = Promise.withResolvers()
  const resolveModel = Promise.withResolvers()
  main = async () => {
    entered.resolve()
    return resolveModel.promise
  }
  const first = invoke("concurrent")
  try {
    await Promise.race([entered.promise, first.then(res => assert.fail(`request exited before model: ${res.code}`))])
    const duplicate = await invoke("concurrent")
    assert.equal(duplicate.code, 202)
    assert.equal((await invoke("concurrent", "turn_status")).body.turn_state, "processing")
    resolveModel.resolve(success())
    const completed = await first
    assert.equal(completed.code, 200)
    assert.equal(completed.body.user_message_id, duplicate.body.user_message_id)
    const replay = await invoke("concurrent", "resume_turn")
    assert.equal(replay.body.deduplicated, true)
    assert.equal(replay.body.assistant_message_id, completed.body.assistant_message_id)
    assert.equal(mainCalls, 1)
  } finally {
    resolveModel.resolve(success())
    await first
  }
})

test("retry after preflight failure loads the saved input and first explicit provider rejection stays retryable", async () => {
  const before = mainCalls
  injectPreflightFailure = true
  const preflight = await invoke("recover", "send", { fileName: "synthetic.txt", fileText: "Synthetic resume excerpt." })
  assert.equal(preflight.code, 503)
  assert.equal(preflight.body.turn_state, "retryable_failed")
  assert.equal(mainCalls, before)
  main = async body => {
    assert.match(JSON.stringify(body.messages), /Synthetic resume excerpt/)
    return Response.json({ error: { message: "PRIVATE_MARKER" } }, { status: 429 })
  }
  const rejection = await invoke("recover", "resume_turn")
  assert.equal(rejection.body.turn_state, "retryable_failed")
  assert.equal(rejection.body.user_message_id, preflight.body.user_message_id)
  assert.doesNotMatch(JSON.stringify(rejection), /PRIVATE_MARKER/)
  main = async () => success()
  const completed = await invoke("recover", "resume_turn")
  assert.equal(completed.body.turn_state, "completed")
  assert.equal(completed.body.user_message_id, preflight.body.user_message_id)
  assert.equal(mainCalls, before + 2)
})

test("unknown provider delivery never allows another paid attempt and status requires authentication", async () => {
  const before = mainCalls
  main = async () => { throw new Error("PRIVATE_MARKER") }
  const failed = await invoke("unknown")
  assert.equal(failed.code, 409)
  assert.equal(failed.body.turn_state, "outcome_unknown")
  const denied = await invoke("unknown", "turn_status", {}, {})
  assert.equal(denied.code, 401)
  assert.equal((await invoke("unknown", "resume_turn")).body.turn_state, "outcome_unknown")
  assert.equal((await invoke("unknown")).body.turn_state, "outcome_unknown")
  assert.equal(mainCalls, before + 1)
  assert.doesNotMatch(JSON.stringify(failed), /PRIVATE_MARKER/)
})

test("a malformed accepted provider response is ambiguous and is never automatically replaced", async () => {
  const before = mainCalls
  main = async () => Response.json({ choices: [] })
  const failed = await invoke("malformed")
  assert.equal(failed.code, 409)
  assert.equal(failed.body.turn_state, "outcome_unknown")
  assert.equal((await invoke("malformed", "resume_turn")).body.turn_state, "outcome_unknown")
  assert.equal(mainCalls, before + 1)
})
