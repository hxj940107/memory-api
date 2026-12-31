import assert from "node:assert/strict"
import fs from "node:fs"
import test from "node:test"
import {
  getSavedMessageId,
  requireSavedMessageId,
} from "../lib/messagePersistence.js"

test("saved assistant response resolves to the database UUID, not the row", () => {
  const row = {
    id: "79dd12a3-cc85-4f68-b7e7-fbc300f22618",
    role: "assistant",
    content: "hello",
  }
  const result = getSavedMessageId({ data: [row] })

  assert.equal(result, row.id)
  assert.equal(typeof result, "string")
  assert.notEqual(result, row)
})

test("invalid add-message payloads do not become assistant IDs", () => {
  assert.equal(getSavedMessageId({ data: [{ id: { value: "bad" } }] }), null)
  assert.equal(getSavedMessageId({ data: [{}] }), null)
})

test("failed or malformed user persistence stops before model execution", () => {
  assert.throws(
    () => requireSavedMessageId({
      ok: false,
      status: 500,
      payload: { error: "temporary database failure" },
      role: "user",
    }),
    /temporary database failure/,
  )
  assert.throws(
    () => requireSavedMessageId({
      ok: false,
      status: 500,
      payload: {
        error: "Message could not be saved",
        code: "message_persistence_failed",
      },
      role: "user",
    }),
    (error) =>
      error.code === "message_persistence_failed" && error.status === 500,
  )
  assert.throws(
    () => requireSavedMessageId({
      ok: true,
      status: 200,
      payload: { data: [] },
      role: "user",
    }),
    /missing a string id/,
  )
  assert.equal(
    requireSavedMessageId({
      ok: true,
      status: 200,
      payload: { data: [{ id: "user-message-id" }] },
      role: "user",
    }),
    "user-message-id",
  )
})

test("assistant reply id comes from the atomic commit before post-chat work", () => {
  const source = fs.readFileSync("api/chat.js", "utf8")
  const completion = source.indexOf('const completion = await transitionChatTurn(supabase, turnKey, "complete"')
  const push = source.indexOf("waitUntil(sendNormalChatPush(", completion)
  assert.ok(completion >= 0 && push > completion)
  assert.match(source.slice(completion, push), /completion.state !== "completed" \|\| !completion.assistant_message_id/)
  assert.match(source, /const assistantMessageId = completion.assistant_message_id/)
  assert.match(source, /assistant_message_id: assistantMessageId/)
})

test("chat requires an acquired user turn before loading history or calling the model", () => {
  const source = fs.readFileSync("api/chat.js", "utf8")
  const claim = source.indexOf("const turn = await transitionChatTurn(")
  const userSave = source.indexOf("const userMessageId = turn.user_message_id")
  const history = source.indexOf("const [historyCandidates, completedUserTurnsResult] = await Promise.all([")
  const model = source.indexOf("let llm = await callChatModel(messages, selectedChatModel")
  assert.ok(claim >= 0 && userSave > claim && history > userSave && model > history)
  assert.match(source.slice(claim, userSave), /if \(!turn.lease_id\) \{[\s\S]*return respondChatTurnState/)
  assert.match(source, /await beginExternalWork\(\)\s*return callLLM/)
})
