import assert from "node:assert/strict"
import { existsSync, readFileSync } from "node:fs"
import test from "node:test"
import { readSyncedOwnedCoreSnapshot } from "../lib/coreMemorySnapshot.js"

const engine = new URL("../pglite/index.js", import.meta.url)
const migrations = [
  "supabase_xiaoc_memory_engine_foundation.sql",
  "supabase_xiaoc_memory_capture_question_contract.sql",
  "supabase_xiaoc_memory_event_capture.sql",
  "supabase_owned_core_snapshot.sql",
  "supabase_xiaoc_memory_library_management.sql",
  "supabase_xiaoc_memory_library_lifecycle.sql",
  "supabase_xiaoc_cross_window_phase3.sql",
]

test("synthetic PostgreSQL schema exercises live Core and ordered preference commits",
  { skip: !existsSync(engine) && "run the isolated suite with an offline PGlite distribution" }, async t => {
  const { PGlite } = await import(engine)
  const { pgcrypto } = await import("../pglite/contrib/pgcrypto.js")
  const { uuid_ossp } = await import("../pglite/contrib/uuid_ossp.js")
  const db = await PGlite.create({ extensions: { pgcrypto, "uuid-ossp": uuid_ossp } })
  t.after(() => db.close())
  await db.exec(`
    create role anon; create role authenticated; create role service_role;
    create table messages (id uuid primary key, user_id text, conversation_id text, role text, content text, created_at timestamptz);
    create table conversations (conversation_id text primary key, user_id text);
    create table conversation_summary (conversation_id text primary key, summary text);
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
    await db.query("insert into messages values ($1,'user',$2,'user',$3,$4)", [id, conv, quote, new Date(base + offset).toISOString()])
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
  const sync = async (conv, refresh = true) => readSyncedOwnedCoreSnapshot(await query(
    "select * from xiaoc_memory_sync_owned_core_snapshot('user',$1,$2)", [conv, refresh],
  ))

  const original = await oldCapture(await add("A", "可以叫我木星。", 0), "她希望我叫她木星。")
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
    for (const conv of ["A", "B", "C"]) assert.equal((await sync(conv)).snapshot, "她希望我叫她银河。")
  })

  await t.test("unpin returns a stable empty Core without deactivating the preference, then delete excludes it", async () => {
    await pin(effective, false, "fixture-unpin")
    for (const conv of ["A", "B", "C"]) {
      const empty = await sync(conv)
      assert.equal(empty.snapshot, "")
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
    for (const conv of ["A", "B", "C"]) assert.equal((await sync(conv)).snapshot, "")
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
})
