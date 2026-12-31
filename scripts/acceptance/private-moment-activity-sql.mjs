import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { pathToFileURL } from "node:url"

const engine = process.env.XIAOC_TEST_PGLITE_DIR
assert.ok(engine, "set XIAOC_TEST_PGLITE_DIR to an offline PGlite dist directory")
const { PGlite } = await import(pathToFileURL(`${engine}/index.js`))
const read = name => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8")
const originalActivitySchema = read("supabase_moment_xiaoc_activity.sql").split("create extension")[0]
const originalTasksSchema = read("supabase_xiaoc_proactive_tasks.sql").split("update public.xiaoc_proactive_tasks")[0]
const migration = read("supabase_private_moment_activity_receipts.sql")
const claim = "2026-12-01T08:00:00Z"
const newClaim = "2026-12-01T08:16:00Z"
const moment = "44ab6401-8126-465d-95a8-c2dc031669b9"
const boundaryMoment = "44ab6401-8126-465d-95a8-c2dc031669ba"

test("Private Moments production migration and receipts in isolated PostgreSQL", async t => {
  const db = await PGlite.create()
  t.after(() => db.close())
  await db.exec(read("tests/fixtures/private-moment-activity-schema.sql") + originalActivitySchema + originalTasksSchema)
  const row = async (sql, params = []) => (await db.query(sql, params)).rows[0]
  const run = (id, action, { owner = "synthetic-owner", claimedAt = claim, content = null, conversation = null } = {}) =>
    row("select public.xiaoc_commit_moment_activity($1,$2,$3,$4,$5,$6) as receipt",
      [id, owner, claimedAt, action, content, conversation]).then(record => record.receipt)
  const activity = async (id, decision, post = moment) => row(`insert into public.moment_xiaoc_activity
    (id,user_id,moment_id,status,source_version,next_check_at,updated_at,decision)
    values ($1::bigint,'synthetic-owner',$2,'processing',($1::bigint)::integer,$3,$3,$4) returning id`, [id, post, claim, decision])
  const receipt = id => row("select liked_at, comment_id, private_follow_up_message_id from public.moment_xiaoc_activity where id=$1", [id])
  const likes = async () => (await row("select likes from public.moment_entries where id=$1", [moment])).likes
  const counts = async () => (await row(`select (select count(*)::int from moment_comments) comments,
    (select count(*)::int from messages) messages`))
  await db.query("insert into moment_entries (id,user_id,author,text,likes) values ($1,'synthetic-owner','fixture','合成动态',2)", [moment])
  await activity(1, "like_and_comment")
  await activity(2, "like_and_comment")
  await activity(3, "private_follow_up")
  await activity(4, "private_follow_up")
  await activity(5, "private_follow_up")
  await db.query("insert into moment_entries (id,user_id,author,text) values ($1,'synthetic-owner','fixture','隔离验收动态')", [boundaryMoment])
  await activity(6, "like_and_comment", boundaryMoment)

  await t.test("additive migration leaves old rows intact, grants execution only to service role", async () => {
    const snapshot = async () => (await row(`select jsonb_agg(to_jsonb(a) order by id) as activities from moment_xiaoc_activity a`)).activities
    const before = await snapshot()
    await db.exec(migration)
    await db.exec(migration)
    assert.deepEqual(await snapshot(), before)
    assert.equal(await likes(), 2)
    const fn = "public.xiaoc_commit_moment_activity(bigint,text,timestamptz,text,text,text)"
    for (const role of ["anon", "authenticated", "service_role"]) {
      const { allowed } = await row("select has_function_privilege($1,$2,'execute') as allowed", [role, fn])
      assert.equal(allowed, role === "service_role")
    }
    await db.exec("set role anon")
    await assert.rejects(run(1, "like"), { code: "42501" })
    await db.exec("reset role; set role service_role")
    assert.equal((await run(1, "like", { owner: "other-owner" })).status, "stale")
    await db.exec("reset role")
  })

  await t.test("lost receipts and repeated claims never increment or comment a second time", async () => {
    await run(1, "like") // Drop the first RPC response.
    await run(1, "comment", { content: "合成评论" })
    const first = await receipt(1)
    assert.ok(first.liked_at && first.comment_id)
    await db.exec(`update moment_xiaoc_activity set status='pending' where id=1;
      update moment_xiaoc_activity set status='processing', updated_at='${newClaim}' where id=1;`)
    assert.equal((await run(1, "like")).status, "stale")
    assert.equal((await run(1, "comment", { content: "迟到的合成评论" })).status, "stale")
    assert.equal((await run(1, "like", { claimedAt: newClaim })).status, "already_applied")
    assert.deepEqual(await run(1, "comment", { claimedAt: newClaim, content: "重复的合成评论" }),
      { status: "already_applied", id: first.comment_id })
    assert.deepEqual(await receipt(1), first)
    assert.equal(await likes(), 3)
    assert.deepEqual(await counts(), { comments: 1, messages: 0 })
    await db.query("delete from moment_comments where id=$1", [first.comment_id])
    assert.equal((await run(1, "comment", { claimedAt: newClaim, content: "补写" })).status, "already_applied")
    assert.equal((await counts()).comments, 0)
  })

  await t.test("a failure on the receipt rolls back both likes and comment inserts", async () => {
    await db.exec(`create function public.synthetic_reject_receipt() returns trigger language plpgsql as $$
      begin raise exception 'synthetic receipt failure'; end; $$;
      create trigger synthetic_reject_receipt before update on moment_xiaoc_activity for each row
      when (old.id=2) execute function public.synthetic_reject_receipt();`)
    await assert.rejects(run(2, "like"), { code: "P0001" })
    await assert.rejects(run(2, "comment", { content: "合成事务回滚" }), { code: "P0001" })
    assert.equal(await likes(), 3)
    assert.deepEqual(await counts(), { comments: 0, messages: 0 })
    await db.exec("drop trigger synthetic_reject_receipt on moment_xiaoc_activity")
    assert.equal((await run(2, "like")).status, "applied")
    assert.equal((await run(2, "comment", { content: "合法重试" })).status, "applied")
    assert.equal(await likes(), 4)
    assert.equal((await counts()).comments, 1)
  })

  await t.test("private delivery, window creation and receipt are atomic and only the first call is eligible to push", async () => {
    assert.equal((await run(3, "private_follow_up")).status, "ready")
    const options = { content: "合成私聊", conversation: "new-window" }
    await db.exec(`create trigger synthetic_reject_receipt before update on moment_xiaoc_activity for each row
      when (old.id=3) execute function public.synthetic_reject_receipt();`)
    await assert.rejects(run(3, "private_follow_up", options), { code: "P0001" })
    assert.equal(await row("select conversation_id from conversations where conversation_id='new-window'"), undefined)
    assert.equal((await counts()).messages, 0)
    await db.exec("drop trigger synthetic_reject_receipt on moment_xiaoc_activity")
    const saved = await run(3, "private_follow_up", options)
    assert.equal(saved.status, "applied")
    assert.deepEqual(await run(3, "private_follow_up", options), { status: "already_applied", id: saved.id })
    assert.deepEqual(await row("select user_id,conversation_id,metadata->>'proactiveActivityId' as activity from messages where id=$1",
      [saved.id]), { user_id: "synthetic-owner", conversation_id: "new-window", activity: "3" })
    assert.equal((await receipt(3)).private_follow_up_message_id, saved.id)
    assert.equal((await counts()).messages, 1)
  })

  await t.test("legacy immediate and retired delayed deliveries are recognized without inserting or pushing", async () => {
    const immediate = await row(`insert into messages (user_id,role,content,metadata)
      values ('synthetic-owner','assistant','既有私聊','{"proactiveActivityId":"4"}') returning id`)
    const delayed = await row(`insert into messages (user_id,role,content,metadata)
      values ('synthetic-owner','assistant','既有延迟私聊','{}') returning id`)
    await db.query(`insert into xiaoc_proactive_tasks (id,user_id,type,source_type,source_id,status,due_at,message_id)
      values (42,'synthetic-owner','moment_private_follow_up','moment',$1,'completed',now(),$2)`, [moment, delayed.id])
    assert.deepEqual(await run(4, "private_follow_up"), { status: "already_applied", id: immediate.id })
    assert.deepEqual(await run(5, "private_follow_up"), { status: "already_applied", id: delayed.id })
    assert.equal((await receipt(4)).private_follow_up_message_id, immediate.id)
    assert.equal((await receipt(5)).private_follow_up_message_id, delayed.id)
    assert.equal((await counts()).messages, 3)
    await db.exec("update xiaoc_proactive_tasks set message_id=null where id=42")
    await db.query(`update messages set metadata='{"proactiveType":"moment_private_follow_up","proactiveTaskId":42}' where id=$1`, [delayed.id])
    await db.exec("update moment_xiaoc_activity set private_follow_up_message_id=null where id=5")
    assert.deepEqual(await run(5, "private_follow_up"), { status: "already_applied", id: delayed.id })
  })

  await t.test("action, conversation and post ownership boundaries fail closed", async () => {
    await assert.rejects(run(6, "private_follow_up"), { code: "22023" })
    await db.exec("insert into conversations values ('other-window','other-owner','foreign')")
    await db.exec("update moment_xiaoc_activity set decision='private_follow_up' where id=6")
    await assert.rejects(run(6, "private_follow_up", { content: "越界", conversation: "other-window" }), { code: "22023" })
    await db.query("update moment_entries set user_id='other-owner' where id=$1", [boundaryMoment])
    await assert.rejects(run(6, "private_follow_up", { content: "越界", conversation: "new-window" }), { code: "P0002" })
    assert.equal((await counts()).messages, 3)
    assert.equal((await receipt(6)).private_follow_up_message_id, null)
  })
})
