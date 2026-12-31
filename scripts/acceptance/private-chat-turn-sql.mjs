import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import { pathToFileURL } from "node:url"
import { resolve } from "node:path"
import test from "node:test"

const enginePath = process.env.XIAOC_PRIVATE_TEST_PGLITE_PACKAGE || process.env.XIAOC_TEST_PGLITE_DIR
assert.ok(enginePath, "Pass the path of a local PGlite package in XIAOC_TEST_PGLITE_DIR")
const { PGlite } = await import(pathToFileURL(resolve(enginePath, "dist/index.js")))
const db = await PGlite.create()
test.after(() => db.close())

await db.exec(`
  create role anon;
  create role authenticated;
  create role service_role;
  create table public.conversations (conversation_id text primary key, user_id text, title text);
  create table public.messages (id uuid primary key default gen_random_uuid(), user_id text,
    conversation_id text, role text, content text, metadata jsonb, created_at timestamptz default clock_timestamp());
`)
await db.exec(readFileSync(new URL("../../supabase_private_chat_turns.sql", import.meta.url), "utf8"))

async function turn(id, action, lease = null, content = null, metadata = null, fileText = null, window = "synthetic") {
  const { rows } = await db.query(`select public.xiaoc_private_chat_turn(
    'user', $1, $2, $3, $4, $5, $6, 'test-model', $7) as result`,
    [window, id, action, lease, content, metadata && JSON.stringify(metadata), fileText])
  return rows[0].result
}
const claim = (id, content = "Synthetic user message", metadata = null, fileText = null) =>
  turn(id, "claim", null, content, metadata, fileText)
const expire = id => db.query("update private_chat_turns set lease_until = clock_timestamp() - interval '1 second' where client_message_id = $1", [id])

test("duplicate intake, replay and competing completion keep one pair of messages", async () => {
  const [a, b] = await Promise.all([claim("same-id"), claim("same-id", "Competing request")])
  assert.equal(a.state, "processing")
  assert.ok(a.lease_id)
  assert.equal(b.lease_id, undefined)
  assert.equal(a.user_message_id, b.user_message_id)
  assert.equal((await turn("same-id", "begin_external", a.lease_id)).authorized, true)
  const [completed, duplicate] = await Promise.all([
    turn("same-id", "complete", a.lease_id, "Synthetic reply", { attachments: [{ id: "synthetic" }] }),
    turn("same-id", "complete", a.lease_id, "Competing reply"),
  ])
  assert.equal(completed.state, "completed")
  assert.equal(completed.assistant_message_id, duplicate.assistant_message_id)
  assert.equal((await claim("same-id")).assistant_message_id, completed.assistant_message_id)
  const { rows } = await db.query("select metadata, content from messages where id = any($1::uuid[])", [[a.user_message_id, completed.assistant_message_id]])
  assert.equal(rows.length, 2)
  assert.ok(rows.some(row => row.content === "Synthetic reply"
    && row.metadata.replyToClientMessageId === "same-id"
    && row.metadata.replyToUserMessageId === a.user_message_id && row.metadata.attachments.length === 1))
})

test("preflight failure and preflight expiry reuse the original input and fence the old lease", async () => {
  const a = await claim("recoverable", "Synthetic attachment", { fileName: "synthetic.txt", replayRequiresFileText: true }, "Synthetic excerpt")
  assert.equal((await turn("recoverable", "fail", a.lease_id)).state, "retryable_failed")
  const b = await turn("recoverable", "resume")
  assert.notEqual(a.lease_id, b.lease_id)
  assert.equal(a.user_message_id, b.user_message_id)
  assert.equal(b.file_text, "Synthetic excerpt")
  await expire("recoverable")
  assert.equal((await turn("recoverable", "status")).state, "retryable_failed")
  const c = await turn("recoverable", "resume")
  assert.equal(c.user_message_id, a.user_message_id)
  assert.equal(c.content, "Synthetic attachment")
  assert.equal((await turn("recoverable", "begin_external", b.lease_id)).authorized, undefined)
  assert.equal((await turn("recoverable", "begin_external", c.lease_id)).authorized, true)
  await turn("recoverable", "complete", c.lease_id, "Recovered reply")
  const { rows } = await db.query("select file_text from private_chat_turns where client_message_id = 'recoverable'")
  assert.equal(rows[0].file_text, null)
})

test("an expired paid attempt is never claimed again and its late result can commit", async () => {
  const a = await claim("ambiguous")
  await turn("ambiguous", "begin_external", a.lease_id)
  await expire("ambiguous")
  assert.equal((await turn("ambiguous", "status")).state, "outcome_unknown")
  assert.equal((await claim("ambiguous")).lease_id, undefined)
  assert.equal((await turn("ambiguous", "resume")).state, "outcome_unknown")
  assert.equal((await turn("ambiguous", "begin_external", a.lease_id)).authorized, undefined)
  assert.equal((await turn("ambiguous", "complete", a.lease_id, "Late result")).state, "completed")
})

test("explicit known rejection releases a turn while ambiguous transport failure stays terminal", async () => {
  const rejected = await claim("rejected")
  await turn("rejected", "begin_external", rejected.lease_id)
  assert.equal((await turn("rejected", "reject_first", rejected.lease_id)).state, "retryable_failed")
  assert.equal((await turn("rejected", "resume")).user_message_id, rejected.user_message_id)
  const lost = await claim("lost-response")
  await turn("lost-response", "begin_external", lost.lease_id)
  assert.equal((await turn("lost-response", "fail", lost.lease_id)).state, "outcome_unknown")
  assert.equal((await claim("lost-response")).lease_id, undefined)
  assert.equal((await turn("lost-response", "status", null, null, null, null, "other-window")).state, "missing")
})

test("legacy unanswered turns stay read-only and late legacy delivery is visible", async () => {
  const { rows } = await db.query(`insert into messages(user_id, conversation_id, role, content, metadata)
    values ('user','synthetic','user','Synthetic legacy message','{"clientMessageId":"legacy"}') returning id`)
  assert.equal((await claim("legacy")).state, "outcome_unknown")
  assert.equal((await turn("legacy", "resume")).lease_id, undefined)
  await db.query(`insert into messages(user_id,conversation_id,role,content,metadata)
    values ('user','synthetic','assistant','Legacy reply',jsonb_build_object('replyToUserMessageId',$1::text))`, [rows[0].id])
  assert.equal((await turn("legacy", "status")).state, "completed")
})

test("file expiry, direct ACL and window deletion fail closed", async () => {
  const a = await claim("expired-input", "Synthetic file", { replayRequiresFileText: true }, "Synthetic excerpt")
  await turn("expired-input", "fail", a.lease_id)
  await db.query("update private_chat_turns set created_at = clock_timestamp() - interval '2 days' where client_message_id = 'expired-input'")
  await db.exec("select public.xiaoc_trim_chat_turn_excerpts()")
  assert.equal((await turn("expired-input", "resume")).state, "input_expired")
  const { rows } = await db.query(`select
    has_table_privilege('service_role','public.private_chat_turns','SELECT') as direct,
    has_function_privilege('authenticated','public.xiaoc_private_chat_turn(text,text,text,text,uuid,text,jsonb,text,text)','EXECUTE') as bypass,
    has_function_privilege('service_role','public.xiaoc_private_chat_turn(text,text,text,text,uuid,text,jsonb,text,text)','EXECUTE') as service`)
  assert.deepEqual(rows[0], { direct: false, bypass: false, service: true })
  await db.query("delete from messages where id = $1", [a.user_message_id])
  assert.equal((await turn("expired-input", "status")).state, "missing")
  assert.equal((await turn("expired-input", "resume")).state, "missing")
})
