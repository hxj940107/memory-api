import { observeModelRequest } from "../lib/modelUsage.js"
import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { privateErrorFields, privateHistoryMetadata, providerHttpError } from "../lib/privateDiagnostics.js"
import { parseActiveContextJudgeOutput } from "../lib/activeContextJudgeOutput.js"
import { parseMomentCandidate } from "../lib/momentPublishing.js"
import { sendExpoPushMessage } from "../lib/pushNotifications.js"
import { buildClaudeRequest } from "../lib/claudeRequest.js"
import { AI_MODELS, AI_ENDPOINTS } from "../lib/aiConfig.js"
import { insertChatImageRequestContext } from "../lib/chatImageGeneration.js"

const privateMarker = "SYNTHETIC_PRIVATE_TEXT"

test("malformed model output leaves lengths and codes rather than text in diagnostics", () => {
  const raw = `{"c":${privateMarker}}`
  const moment = parseMomentCandidate(raw)
  const active = parseActiveContextJudgeOutput(raw, { finishReason: privateMarker })
  assert.equal(moment.parseFailed, true)
  assert.equal(moment.outputChars, raw.length)
  assert.equal(active.diagnostics.parse_failed, true)
  assert.equal(active.diagnostics.raw_output_chars, raw.length)
  assert.ok(active.diagnostics.error_code)
  assert.doesNotMatch(JSON.stringify({ moment, diagnostics: active.diagnostics }), new RegExp(privateMarker))
})

test("chat HTTP error preserves the status and never reads the provider's error body", async () => {
  const source = readFileSync("api/chat.js", "utf8")
  const call = vm.runInNewContext(`${source.slice(source.indexOf("async function callLLM("),
    source.indexOf("async function loadBoundSharedContext("))}\ncallLLM`, {
    AI_ENDPOINTS, AI_MODELS, buildClaudeRequest, providerHttpError, insertChatImageRequestContext, observeModelRequest,
    process: { env: {} },
    fetch: async () => ({ ok: false, status: 429, json: () => assert.fail(privateMarker) }),
  })
  await assert.rejects(call([{ role: "user", content: "Synthetic turn" }]), { code: "provider_http_error", status: 429 })
})

test("history keeps app delivery and rendering fields while omitting old diagnostic text", () => {
  const data = privateHistoryMetadata({
    clientMessageId: "synthetic-client",
    privateChatTurnState: "processing",
    attachments: [{ id: "synthetic-attachment" }],
    proactiveAttentionShadow: { judge: { raw_output_summary: privateMarker } },
    raw_output_summary: privateMarker,
  })
  assert.deepEqual(data, { clientMessageId: "synthetic-client", privateChatTurnState: "processing",
    attachments: [{ id: "synthetic-attachment" }] })
  assert.deepEqual(privateErrorFields({ status: 502, code: privateMarker, message: privateMarker }), { status: 502 })
  assert.deepEqual(privateErrorFields({ code: "23505", details: privateMarker }), { diagnostic_code: "23505" })
})

test("Push rejection uses allowlisted receipt codes and discards echoed request text", async () => {
  const report = await sendExpoPushMessage({ to: "ExpoPushToken[synthetic]" }, {
    fetchImpl: async () => new Response(JSON.stringify({
      data: { status: "error", message: privateMarker, details: { error: "DeviceNotRegistered" } },
    })),
  })
  assert.equal(report.error, "DeviceNotRegistered")
  assert.equal(report.reason, "expo_push_ticket_rejected")
  assert.doesNotMatch(JSON.stringify(report), new RegExp(privateMarker))
})
