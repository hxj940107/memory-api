import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { pathToFileURL } from "node:url"
import { readSyncedOwnedCoreSnapshot } from "../lib/coreMemorySnapshot.js"
import { selectSummarySegmentsForPrompt } from "../lib/summarySegments.js"

const engine = process.env.XIAOC_TEST_PGLITE_DIR
  ? pathToFileURL(`${process.env.XIAOC_TEST_PGLITE_DIR}/index.js`)
  : new URL("../pglite/index.js", import.meta.url)
const migrations = [
  "supabase_xiaoc_memory_engine_foundation.sql",
  "supabase_xiaoc_memory_capture_question_contract.sql",
  "supabase_xiaoc_memory_event_capture.sql",
  "supabase_owned_core_snapshot.sql",
  "supabase_xiaoc_memory_library_management.sql",
  "supabase_xiaoc_memory_library_lifecycle.sql",
  "supabase_xiaoc_cross_window_phase3.sql",
  "supabase_shared_contexts.sql",
  "supabase_xiaoc_dialogue_consistency.sql",
]

test("synthetic PostgreSQL schema exercises live Core and ordered preference commits",
  { skip: !existsSync(engine) && "run the isolated suite with an offline PGlite distribution" }, async t => {
  const { PGlite } = await import(engine)
  const { pgcrypto } = await import(new URL("contrib/pgcrypto.js", engine))
  const { uuid_ossp } = await import(new URL("contrib/uuid_ossp.js", engine))
  const db = await PGlite.create({ extensions: { pgcrypto, "uuid-ossp": uuid_ossp } })
  t.after(() => db.close())
  await db.exec(`
    create role anon; create role authenticated; create role service_role bypassrls;
    create table messages (id uuid primary key, user_id text, conversation_id text, role text, content text, created_at timestamptz, metadata jsonb);
    grant select on messages to service_role;
    create table conversations (conversation_id text primary key, user_id text);
    create table conversation_summary (conversation_id text primary key, summary text, updated_at timestamptz,
      last_summarized_at timestamptz, summary_segments jsonb not null default '[]');
    insert into conversations values ('A','user'),('B','user'),('C','user'),('foreign','other');
    create schema extensions;
    create domain extensions.vector as text;
    create function extensions.vector_dims(extensions.vector) returns integer language sql as 'select 1';
  `)
  for (const file of migrations) {
    // Only the unused pgvector type is stubbed. Memory and version RPCs
    // and the immutable/integrity triggers execute from repository SQL.
    await db.exec(readFileSync(file, "utf8").replace("create extension if not exists vector with schema extensions;", ""))
  }
  const query = async (sql, params = []) => (await db.query(sql, params)).rows[0]
  let sequence = 0
  const base = Date.now() - 86400000
  async function add(conv, quote, offset) {
    const id = `93890000-0000-4000-8000-${String(++sequence).padStart(12, "0")}`
    await db.query("insert into messages (id,user_id,conversation_id,role,content,created_at) values ($1,'user',$2,'user',$3,$4)", [id, conv, quote, new Date(base + offset).toISOString()])
    return { id, conv, quote }
  }
  const sources = m => JSON.stringify([{
    source_message_id: m.id, source_role: "user", evidence_text: m.quote, evidence_type: "confirmation",
  }])
  const eventKey = m => `capture-event-v1:${m.conv}:${m.id}`
  const oldCapture = async (m, canonical) => (await query(
    "select xiaoc_memory_capture_event_verified('user',$1,$2,$2,$3,$4,'relationship_preference','{}',$5) as id",
    [m.conv, m.id, sources(m), canonical, eventKey(m)],
  )).id
  const catalog = async () => (await query("select xiaoc_memory_preference_catalog('user') as data")).data
  const apply = async (m, canonical, preference) => (await query(
    "select xiaoc_memory_capture_current_preference('user',$1,$2,$2,$3,$4,'relationship_preference','{}',$5,$6) as id",
    [m.conv, m.id, sources(m), canonical, eventKey(m), JSON.stringify({ intent: "durable", ...preference })],
  )).id
  const pin = (id, active, key) => query(
    "select xiaoc_memory_set_pin('user',$1,$2,0,'fixture',$3)", [id, active, key],
  )
  const readChatState = async conv => (await query(
    "select xiaoc_read_chat_memory_state('user',$1) as state", [conv],
  )).state
  const readAddress = async conv => (await readChatState(conv)).address
  const sync = async (conv, refresh = true) => readSyncedOwnedCoreSnapshot(await query(
    "select * from xiaoc_memory_sync_owned_core_snapshot('user',$1,$2)", [conv, refresh],
  ))

  const originalSource = await add("A", "可以叫我木星。", 0)
  const original = await oldCapture(originalSource, "她希望我叫她木星。")
  await pin(original, true, "fixture-initial")
  let effective

  await t.test("other windows refresh after ordered capture and discard stale events", async () => {
    await query("select * from xiaoc_memory_initialize_owned_core_snapshot('user','A')")
    await query("select * from xiaoc_memory_initialize_owned_core_snapshot('user','B')")
    const delayed = await add("A", "以后叫我水星。", 1000)
    const current = await add("B", "以后叫我海王星。", 2000)
    const preference = { slot: "address_user", target_id: original, catalog_version: (await catalog()).version }
    effective = await apply(current, "她希望我叫她海王星。", preference)
    assert.ok(effective && effective !== original)
    assert.equal(await apply(delayed, "她希望我叫她水星。", preference), null)
    assert.equal(await apply(current, "她希望我叫她海王星。", preference), null)
    for (const conv of ["A", "B", "C"]) {
      const first = await sync(conv)
      const next = await sync(conv)
      assert.equal(first.snapshot, "她希望我叫她海王星。")
      assert.deepEqual(first.sourceMemoryIds, [effective])
      assert.deepEqual(first.createdAt, next.createdAt)
      assert.equal(first.hash, next.hash)
    }
  })

  await t.test("summary correction uses only owner and window scoped user evidence, preserving stored continuity", async () => {
    const storedSummary = "她希望我叫她木星。\n\n她和小C一起拼过一张合成拼图。"
    const coveredUntil = new Date(base + 500).toISOString()
    const payload = [{ id: "fixture-summary", covered_message_ids: [originalSource.id],
      covered_until: coveredUntil, content: storedSummary }]
    await query("update conversation_summary set summary=$1,summary_segments=$2 where conversation_id='A'", [storedSummary, JSON.stringify(payload)])
    const baseline = await readChatState("A")
    assert.deepEqual(Object.keys(baseline).sort(), ["address", "core"])
    await db.exec(readFileSync("supabase_private_main_chat_summary_evidence.sql", "utf8"))
    const actual = await readChatState("A")
    assert.deepEqual(actual.core, baseline.core)
    assert.deepEqual(actual.address, baseline.address)
    assert.equal(actual.address.address_user.id, effective)
    assert.deepEqual(actual.superseded_summary_facts.map(fact => ({
      ...fact, replaced_before: new Date(fact.replaced_before).toISOString(),
    })), [{
      source_message_id: originalSource.id, content: "她希望我叫她木星。",
      replaced_before: new Date(base + 2000).toISOString(),
    }])
    assert.deepEqual((await readChatState("B")).superseded_summary_facts, [])
    await assert.rejects(readChatState("foreign"), { message: "OWNED_CORE_CONVERSATION_NOT_FOUND" })
    await db.exec("set role service_role")
    try {
      assert.deepEqual(await readChatState("A"), actual)
    } finally {
      await db.exec("reset role")
    }
    assert.equal(selectSummarySegmentsForPrompt(payload, [], 1600, {
      supersededFacts: actual.superseded_summary_facts,
    }).content, "她和小C一起拼过一张合成拼图。")
    assert.deepEqual(await query("select summary, summary_segments from conversation_summary where conversation_id='A'"), {
      summary: storedSummary, summary_segments: payload,
    })
    await query("update conversation_summary set summary=null,summary_segments='[]' where conversation_id='A'")
  })

  await t.test("reaffirmation protects against a delayed reversal without rebuilding", async () => {
    const before = await sync("B")
    const delayed = await add("A", "改成叫我土星。", 3000)
    const reaffirm = await add("B", "继续叫我海王星。", 4000)
    const preference = { slot: "address_user", target_id: effective, catalog_version: (await catalog()).version }
    assert.equal(await apply(reaffirm, "她希望我叫她海王星。", preference), null)
    assert.equal(await apply(delayed, "她希望我叫她土星。", preference), null)
    assert.deepEqual((await sync("B")).createdAt, before.createdAt)
    assert.equal((await query("select count(*)::int as count from memory_items where lifecycle_status='active'")).count, 1)
  })

  await t.test("early commit followed by a later statement advances the same lineage", async () => {
    const early = await add("A", "叫我金星。", 5000)
    const late = await add("B", "我最后确认叫我月亮。", 6000)
    const basedOnOld = { slot: "address_user", target_id: effective, catalog_version: (await catalog()).version }
    assert.ok(await apply(early, "她希望我叫她金星。", basedOnOld))
    effective = await apply(late, "她希望我叫她月亮。", basedOnOld)
    assert.ok(effective)
    assert.equal((await sync("A")).snapshot, "她希望我叫她月亮。")
  })

  await t.test("manual edit transfers the pin and beats prior user-message evidence", async () => {
    const delayed = await add("C", "换成火星。", 7000)
    const previousEdition = effective
    const edit = await query("select xiaoc_memory_edit_owned('user',$1,$2,'relationship_preference',1,'fixture','edit-1') as value",
      [previousEdition, "她希望我叫她银河。"])
    effective = edit.value.memory_id
    assert.equal(await sync("B", false), null, "warmup may not reuse or rebuild stale snapshot")
    assert.equal(await apply(delayed, "她希望我叫她火星。", {
      slot: "address_user", target_id: previousEdition, catalog_version: (await catalog()).version,
    }), null)
    for (const conv of ["A", "B", "C"]) {
      assert.equal((await sync(conv)).snapshot, "她希望我叫她银河。")
      assert.deepEqual((await readAddress(conv)).address_user, {
        state: "active", id: effective, content: "她希望我叫她银河。",
      })
    }
  })

  await t.test("unpin returns a stable empty Core without deactivating the preference, then delete excludes it", async () => {
    await pin(effective, false, "fixture-unpin")
    for (const conv of ["A", "B", "C"]) {
      const empty = await sync(conv)
      assert.equal(empty.snapshot, "")
      assert.equal((await readAddress(conv)).address_user.content, "她希望我叫她银河。")
      assert.deepEqual((await sync(conv)).createdAt, empty.createdAt)
    }
    assert.ok((await catalog()).items.some(item => item.id === effective), "unpin preserves normal eligibility")
    await pin(effective, true, "fixture-repin")
    assert.equal((await sync("B")).snapshot, "她希望我叫她银河。")
    const delayed = await add("C", "旧请求改叫火星。", 8000)
    await query("select xiaoc_memory_delete_owned('user',$1,'fixture','delete-1')", [effective])
    assert.equal(await apply(delayed, "她希望我叫她火星。", {
      slot: "address_user", target_id: effective, catalog_version: (await catalog()).version,
    }), null)
    assert.ok(!(await catalog()).items.some(item => item.id === effective))
    for (const conv of ["A", "B", "C"]) {
      assert.equal((await sync(conv)).snapshot, "")
      assert.deepEqual((await readAddress(conv)).address_user, { state: "inactive" })
    }
  })

  await t.test("an untargeted candidate from a stale catalog cannot create conflicting preference", async () => {
    const version = (await catalog()).version
    const m1 = await add("A", "以后提醒我前先问一下。", 9000)
    const m2 = await add("B", "提醒我不用先问。", 10000)
    const preference = { slot: null, target_id: null, catalog_version: version }
    assert.ok(await apply(m2, "她希望提醒前不用先问。", preference))
    assert.equal(await apply(m1, "她希望提醒前先问一下。", preference), null)
    await assert.rejects(sync("foreign"), /OWNED_CORE_CONVERSATION_NOT_FOUND/)
    assert.equal((await query(`select has_function_privilege('authenticated',
      'xiaoc_memory_capture_current_preference(text,text,uuid,uuid,jsonb,text,text,jsonb,text,jsonb)','execute') as allowed`)).allowed, false)
  })

  await t.test("summary CAS rejects same-version and post-reset late writes without changing Core", async () => {
    const getSummary = () => query("select summary, updated_at::text, last_summarized_at::text from conversation_summary where conversation_id = 'A'")
    const commit = async (previous, text, checkpoint, reset = false) => (await query(
      "select xiaoc_commit_conversation_summary('user','A',$1,$2,$3,'[]',$4,$5) as committed",
      [previous?.updated_at ?? null, previous?.last_summarized_at ?? null, text, checkpoint, reset],
    )).committed
    const initial = await getSummary()
    const checkpoint = "2026-01-02T00:00:00Z"
    const coreBefore = await sync("A")
    const attempts = await Promise.all([commit(initial, "先完成的摘要", checkpoint), commit(initial, "迟到的摘要", checkpoint)])
    assert.deepEqual(attempts, [true, false])
    const current = await getSummary()
    assert.equal(current.summary, "先完成的摘要")
    assert.equal(await commit(null, null, null, true), true)
    assert.equal(await commit(current, "旧任务写回", checkpoint), false)
    assert.equal((await getSummary()).summary, null)
    assert.deepEqual(await sync("A"), coreBefore)
  })

  await t.test("shared context CAS preserves newer work and rejects a changed binding", async () => {
    const shared = await query("insert into shared_contexts (user_id,title) values ('user','合成项目') returning id,updated_at::text")
    const bound = await query("update conversations set shared_context_id=$1,shared_context_bound_at=clock_timestamp() where conversation_id='A' returning shared_context_bound_at::text", [shared.id])
    const commit = async (version, content) => (await query(
      "select xiaoc_commit_shared_working_context('user','A',$1,$2,$3,$4) as committed",
      [shared.id, bound.shared_context_bound_at, version, JSON.stringify({ progress: content })],
    )).committed
    const results = await Promise.all([commit(shared.updated_at, "新版"), commit(shared.updated_at, "旧版")])
    assert.deepEqual(results, [true, false])
    const current = await query("select working_context, updated_at::text from shared_contexts where id=$1", [shared.id])
    assert.equal(current.working_context.progress, "新版")
    await db.exec("update conversations set shared_context_bound_at = clock_timestamp() + interval '1 second' where conversation_id='A'")
    assert.equal(await commit(current.updated_at, "已解绑结果"), false)
  })

  await t.test("metadata patches merge under the row lock and preserve provenance and attachments", async () => {
    const message = await add("A", "合成消息", 11000)
    await query("update messages set role='assistant',metadata=$2 where id=$1", [
      message.id, JSON.stringify({ attachments: [{ id: "synthetic-image" }], crossWindowHistoryDerived: true }),
    ])
    const patch = async (owner, role, value) => (await query(
      "select xiaoc_merge_message_metadata($1,'A',$2,$3,$4) as committed",
      [owner, message.id, role, JSON.stringify(value)],
    )).committed
    assert.deepEqual(await Promise.all([
      patch("user", "assistant", { activeConversationContext: { items: [] } }),
      patch("user", "assistant", { sharedContext: { id: "synthetic-context" } }),
    ]), [true, true])
    assert.equal(await patch("foreign", "assistant", { attachments: [] }), false)
    assert.equal(await patch("user", "user", { attachments: [] }), false)
    const row = await query("select metadata from messages where id=$1", [message.id])
    assert.deepEqual(row.metadata, {
      attachments: [{ id: "synthetic-image" }], crossWindowHistoryDerived: true,
      activeConversationContext: { items: [] }, sharedContext: { id: "synthetic-context" },
    })
    for (const name of ["xiaoc_merge_message_metadata", "xiaoc_commit_shared_working_context",
      "xiaoc_commit_conversation_summary", "xiaoc_read_chat_memory_state", "xiaoc_current_address_preferences"]) {
      const grants = await query(`select has_function_privilege('authenticated',p.oid,'execute') as authenticated,
        has_function_privilege('anon',p.oid,'execute') as anon, has_function_privilege('service_role',p.oid,'execute') as service
        from pg_proc p join pg_namespace n on n.oid = p.pronamespace where n.nspname = 'public' and p.proname = $1`, [name])
      assert.deepEqual(grants, { authenticated: false, anon: false, service: true })
    }
  })
})
