import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { formatProactiveContactHistory } from "../../lib/proactiveContact.js"

const distribution = process.env.XIAOC_TEST_PGLITE_DIR
assert.ok(distribution, "set XIAOC_TEST_PGLITE_DIR to an offline PGlite dist directory")
const { PGlite } = await import(pathToFileURL(`${distribution}/index.js`))
const file = name => readFileSync(new URL(`../../${name}`, import.meta.url), "utf8")
const claim = "2026-12-01T08:00:00Z"
const postId = "aa02176e-cbb9-4064-b0e7-4b5c7922f401"

test("owner-wide proactive context and coordinated delivery use the migrated PostgreSQL schema", async t => {
  const db = await PGlite.create()
  t.after(() => db.close())
  await db.exec(file("tests/fixtures/private-moment-activity-schema.sql"))
  await db.exec(file("supabase_moment_xiaoc_activity.sql").split("create extension")[0])
  await db.exec(file("supabase_xiaoc_proactive_tasks.sql").split("update public.xiaoc_proactive_tasks")[0])
  await db.exec(file("supabase_private_moment_activity_receipts.sql"))
  await db.exec(file("supabase_private_proactive_contact.sql"))
  const query = (sql, params = []) => db.query(sql, params).then(result => result.rows[0])
  const snapshot = owner => query("select public.xiaoc_read_proactive_contacts($1) data", [owner]).then(result => result.data)
  const task = (id, owner, source, payload = {}) => query(`insert into public.xiaoc_proactive_tasks
    (id,user_id,type,source_type,source_id,status,due_at,updated_at,payload)
    values ($1,$2,$3,'fixture',$1::bigint::text,'processing',$4,$4,$5) returning id`, [id, owner, source, claim, JSON.stringify(payload)])
  const commit = (owner, source, id, state, window, options = {}) => query(`select public.xiaoc_commit_proactive_contact(
    $1,$2,$3,$4,$5,$6,$7,$8,$9,$10) data`, [owner, source, id, options.claimedAt || claim, state.latest_user_id,
    state.latest_contact_id, window, options.content || "合成表达", JSON.stringify(options.metadata || {}), options.deliveryTaskId || null])
    .then(result => result.data)

  await t.test("ordinary chat cannot displace cross-window contacts and response states never claim she read a message", async () => {
    await db.exec(`insert into messages(user_id,conversation_id,role,content,created_at,metadata) values
      ('story','window-old','assistant','历史推测正文',now()-interval '180 minutes','{"proactive":true,"proactiveType":"weather_shadow_check","crossWindowHistoryDerived":true}'),
      ('story','window-a','assistant','我有一点想你。',now()-interval '110 minutes','{"proactive":true,"proactiveType":"inactivity_reach_out","inactivityGeneration":{"contact_motivation":"想和她待一会"}}'),
      ('story','window-b','assistant','我刚看见你的动态。',now()-interval '80 minutes','{"proactive":true,"proactiveType":"moment_private_follow_up"}'),
      ('story','window-b','user','她的私人才不进入主动历史',now()-interval '70 minutes','{}'),
      ('story','window-c','assistant','今天还顺利吗？',now()-interval '25 minutes','{"proactive":true,"proactiveType":"proactive_attention_wakeup"}'),
      ('story','window-d','assistant','过来抱一下。',now()-interval '20 minutes','{"proactive":true,"proactiveType":"inactivity_reach_out"}'),
      ('other','window-forged','assistant','不同 owner 的内容',now()-interval '10 minutes','{"proactive":true}');
      insert into messages(user_id,conversation_id,role,content,created_at,metadata)
      select 'story','ordinary','assistant','只是一条普通回复',now()-i*interval '1 second','{}' from generate_series(1,40) i;`)
    const state = await snapshot("story")
    assert.equal(state.contacts.length, 5)
    assert.deepEqual(state.contacts.map(item => item.response),
      ["no_later_user_message", "no_later_user_message", "same_window", "other_window", "other_window"])
    const prompt = formatProactiveContactHistory(state)
    assert.match(prompt, /连续2次联系后未见她发消息/)
    assert.match(prompt, /朋友圈私聊｜她后来在同窗发过消息/)
    assert.match(prompt, /自然靠近｜她后来在其他窗口发过消息｜当时动机：想和她待一会｜我发过：我有一点想你。/)
    assert.doesNotMatch(JSON.stringify(state), /私人才不|历史推测正文|普通回复|不同 owner/)
  })

  await t.test("one earlier send invalidates other in-flight sources, while a fresh source still uses its own eligibility", async () => {
    await task(1, "owner", "proactive_attention_wakeup")
    await task(2, "owner", "weather_shadow_check")
    await query(`insert into moment_entries (id,user_id,author,text) values($1,'owner','fixture','Synthetic post')`, [postId])
    await query(`insert into moment_xiaoc_activity(id,user_id,moment_id,status,decision,next_check_at,updated_at)
      values(3,'owner',$1,'processing','private_follow_up',$2,$2)`, [postId, claim])
    const before = await snapshot("owner")
    const sent = await commit("owner", "proactive_attention_wakeup", 1, before, "attention-window")
    assert.equal(sent.status, "applied")
    assert.equal((await commit("owner", "weather_shadow_check", 2, before, "weather-window")).status, "contact_advanced")
    assert.equal((await commit("owner", "moment_private_follow_up", 3, before, "moment-window")).status, "contact_advanced")
    assert.equal((await query("select private_follow_up_message_id from moment_xiaoc_activity where id=3")).private_follow_up_message_id, null)
    assert.deepEqual(await commit("owner", "proactive_attention_wakeup", 1, before, "wrong-after-retry"), {
      status: "already_applied", id: sent.id, conversation_id: "attention-window",
    })
    assert.equal((await query("select message_id from xiaoc_proactive_tasks where id=1")).message_id, sent.id)
    const current = await snapshot("owner")
    const moment = await commit("owner", "moment_private_follow_up", 3, current, "moment-window")
    assert.equal(moment.status, "applied")
    assert.equal((await commit("owner", "moment_private_follow_up", 3, current, "moment-window")).id, moment.id)
    assert.equal((await query("select count(*)::int n from messages where user_id='owner'")).n, 2)
  })

  await t.test("an owner reply in another window invalidates generation and a new claim fences out the old worker", async () => {
    await task(4, "reply-owner", "inactivity_reach_out")
    const original = await snapshot("reply-owner")
    await db.exec(`insert into messages(user_id,conversation_id,role,content) values('reply-owner','elsewhere','user','Synthetic reply')`)
    assert.equal((await commit("reply-owner", "inactivity_reach_out", 4, original, "old-window")).status, "user_advanced")
    const updatedClaim = "2026-12-01T08:16:00Z"
    await query("update xiaoc_proactive_tasks set updated_at=$1 where id=4", [updatedClaim])
    const current = await snapshot("reply-owner")
    assert.equal((await commit("reply-owner", "inactivity_reach_out", 4, current, "old-window")).status, "stale")
    assert.equal((await commit("other-owner", "inactivity_reach_out", 4, current, "old-window", { claimedAt: updatedClaim })).status, "stale")
    assert.equal((await query("select count(*)::int n from messages where user_id='reply-owner' and role='assistant'")).n, 0)
  })

  await t.test("a recreated inactivity task keeps the original budget delivery key", async () => {
    await task(5, "recreated", "inactivity_reach_out", { assistant_message_id: "original-anchor" })
    await db.exec(`insert into xiaoc_proactive_tasks(id,user_id,type,source_type,source_id,status,due_at,payload)
      values(6,'recreated','inactivity_contact_budget','silence_anchor','original-anchor','completed',now(),'{"delivery_task_id":19}')`)
    const current = await snapshot("recreated")
    await assert.rejects(commit("recreated", "inactivity_reach_out", 5, current, "window", { deliveryTaskId: 20 }), { code: "22023" })
    const result = await commit("recreated", "inactivity_reach_out", 5, current, "window", { deliveryTaskId: 19 })
    assert.equal(result.status, "applied")
    assert.deepEqual(await query("select metadata->>'proactiveTaskId' as delivery_key from messages where id=$1", [result.id]), { delivery_key: "19" })
  })

  await t.test("both RPCs are restricted to the service role", async () => {
    for (const signature of ["xiaoc_read_proactive_contacts(text)",
      "xiaoc_commit_proactive_contact(text,text,bigint,timestamptz,uuid,uuid,text,text,jsonb,bigint)"]) {
      for (const role of ["anon", "authenticated", "service_role"]) {
        const result = await query("select has_function_privilege($1,$2,'execute') allowed", [role, `public.${signature}`])
        assert.equal(result.allowed, role === "service_role")
      }
    }
  })
})
