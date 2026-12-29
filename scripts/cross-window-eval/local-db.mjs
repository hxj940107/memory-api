import { readFileSync } from "node:fs"

export const OWNER_UUID = "71110000-0000-4000-8000-000000000001"
export const DB_SCHEMAS = [
  "supabase_xiaoc_memory_engine_foundation.sql",
  "supabase_xiaoc_memory_capture_question_contract.sql",
  "supabase_xiaoc_memory_event_capture.sql",
  "supabase_owned_core_snapshot.sql",
  "supabase_xiaoc_memory_library_management.sql",
  "supabase_xiaoc_memory_library_lifecycle.sql",
  "supabase_xiaoc_memory_engine_m3d0_retrieval.sql",
  "supabase_xiaoc_cross_window_phase3.sql",
]
const BASE = `
create role anon; create role authenticated; create role service_role;
create schema extensions;
create domain extensions.vector as text;
create function extensions.vector_dims(extensions.vector) returns integer language sql as 'select 1';
create function extensions.eval_vector_distance(extensions.vector,extensions.vector)
  returns double precision language sql as 'select 0::double precision';
create operator extensions.<=> (leftarg=extensions.vector,rightarg=extensions.vector,function=extensions.eval_vector_distance);
create table messages (
  id uuid primary key default gen_random_uuid(), user_id text, conversation_id text,
  role text, content text, metadata jsonb default '{}', created_at timestamptz default clock_timestamp()
);
create table conversations (conversation_id text primary key, user_id text, title text, shared_context_bound_at timestamptz);
create table conversation_summary (
  conversation_id text primary key, summary text, summary_segments jsonb default '[]',
  last_summarized_at timestamptz, updated_at timestamptz default clock_timestamp(),
  core_memory_snapshot text, core_memory_snapshot_hash text,
  core_memory_snapshot_created_at timestamptz, core_memory_source_bucket_ids text[]
);
create table user_state (
  user_id text primary key, last_conversation text, last_conversation_id text, updated_at timestamptz,
  push_token text, push_notifications_enabled boolean, push_preview_enabled boolean,
  inactivity_reach_out_mode text default 'off'
);
create table companion_instances (user_id uuid primary key, lifecycle_status text);
insert into companion_instances values ('${OWNER_UUID}', 'active');
create table xiaoc_proactive_tasks (id uuid default gen_random_uuid(), user_id text, type text, status text,
  last_error text, updated_at timestamptz, conversation_id text);
`

const IDENT = /^[a-z_][a-z_0-9]*$/i
function col(name) {
  const match = /^([a-z_][a-z_0-9]*)(?:(->>?)([a-z_][a-z_0-9]*))?$/i.exec(name)
  if (!match) throw new Error("SYNTHETIC_COLUMN_UNSUPPORTED:" + name)
  const [, base, op, path] = match
  return `"${base}"${op ? `${op}'${path}'` : ""}`
}
function project(fields) {
  if (fields === "*") return fields
  return fields.split(",").map(item => {
    const [a, b] = item.trim().split(":")
    return b ? `${col(b)} as ${col(a)}` : col(a)
  }).join(",")
}
const value = v => v && Object.getPrototypeOf(v) === Object.prototype ? JSON.stringify(v) : v
const normalizeDates = rows => rows.map(row => Object.fromEntries(Object.entries(row)
  .map(([key, v]) => [key, v instanceof Date ? v.toISOString() : v])))
const tableRpc = new Set([
  "xiaoc_memory_sync_owned_core_snapshot", "xiaoc_memory_initialize_owned_core_snapshot",
  "xiaoc_memory_retrieve_lexical_candidates", "xiaoc_memory_retrieve_candidate_relations",
])
export async function createDatabase(engine) {
  const { PGlite } = await import(new URL("index.js", engine))
  const { pgcrypto } = await import(new URL("contrib/pgcrypto.js", engine))
  const { uuid_ossp } = await import(new URL("contrib/uuid_ossp.js", engine))
  const db = await PGlite.create({ extensions: { pgcrypto, "uuid-ossp": uuid_ossp } })
  try {
    await db.exec(BASE)
    for (const name of DB_SCHEMAS) {
      await db.exec(readFileSync(name, "utf8").replace("create extension if not exists vector with schema extensions;", ""))
    }
  } catch (e) { await db.close(); throw e }
  return db
}

export function makeLocalClient(db, trace) {
  return {
    async rpc(name, parameters) {
      if (name === "claim_moment_check") return { data: [], error: null }
      try {
        if (!IDENT.test(name)) throw new Error("SYNTHETIC_RPC_UNSUPPORTED")
        const params = Object.entries(parameters)
        const args = params.map(([key], i) => `${col(key)} => $${i + 1}`).join(",")
        const call = `public."${name}"(${args})`
        const result = normalizeDates((await db.query(tableRpc.has(name) ? `select * from ${call}` : `select ${call} as value`,
          params.map(([, v]) => value(v)))).rows)
        const data = tableRpc.has(name) ? result : result[0]?.value
        if (/memory_(?:capture|event_decide|retrieve|sync_owned|initialize_owned|preference_catalog)/.test(name)) {
          trace.push({ kind: "rpc", name, parameters, data })
        }
        return { data, error: null }
      } catch (error) {
        trace.push({ kind: "database-error", name, code: error.code, message: error.message })
        return { error: { code: error.code || "SQL_RUNTIME", message: error.message }, data: null }
      }
    },
    from(table) {
      if (!IDENT.test(table)) throw new Error("SYNTHETIC_TABLE_UNSUPPORTED")
      const args = [], filters = [], order = []
      let fields = "*", operation = "read", payload, options = {}, selected = false, limit, signal
      const param = v => `$${args.push(value(v))}`
      const where = () => filters.length ? ` where ${filters.join(" and ")}` : ""
      const attach = (k, op, v) => { filters.push(`${col(k)} ${op} ${param(v)}`); return q }
      async function exec(single) {
        try {
          if (signal?.aborted) throw new Error("SYNTHETIC_QUERY_ABORTED")
          const target = `public."${table}"`
          let sql
          if (operation === "read") {
            if (fields.startsWith("shared_context_bound_at,")) {
              sql = `select shared_context_bound_at, null::jsonb as shared_context from ${target}${where()}`
            } else if (options.head) {
              sql = `select count(*)::int as count from ${target}${where()}`
            } else sql = `select ${project(fields)} from ${target}${where()}`
            if (order.length) sql += ` order by ${order.join(",")}`
            if (Number.isInteger(limit)) sql += ` limit ${limit}`
          } else if (operation === "update") {
            const assigns = Object.entries(payload).map(([k, v]) => `${col(k)}=${param(v)}`).join(",")
            sql = `update ${target} set ${assigns}${where()}`
          } else {
            const batch = Array.isArray(payload) ? payload : [payload]
            const keys = Object.keys(batch[0])
            sql = `insert into ${target} (${keys.map(col).join(",")}) values ${batch.map(row =>
              `(${keys.map(k => param(row[k])).join(",")})`).join(",")}`
            if (operation === "upsert") {
              const keysConflict = (options.onConflict || "user_id").split(",")
              sql += ` on conflict (${keysConflict.map(col).join(",")}) ${options.ignoreDuplicates
                ? "do nothing" : "do update set " + keys.filter(k => !keysConflict.includes(k)).map(k => `${col(k)}=excluded.${col(k)}`).join(",")}`
            }
          }
          if (operation !== "read" && selected) sql += ` returning ${project(fields)}`
          const rows = normalizeDates((await db.query(sql, args)).rows)
          if (signal?.aborted) throw new Error("SYNTHETIC_QUERY_ABORTED")
          if (table === "messages" && fields.includes("crossWindowHistoryDerived")) trace.push({ kind: "history-candidates", rows })
          if (options.head) return { data: null, error: null, count: rows[0]?.count || 0 }
          if (single && rows.length > 1) throw new Error("SYNTHETIC_EXPECTED_ONE_ROW")
          return { data: single ? rows[0] || null : rows, error: null }
        } catch (error) {
          trace.push({ kind: "database-error", name: table, code: error.code, message: error.message })
          return { data: null, error: { code: error.code || "SQL_RUNTIME", message: error.message } }
        }
      }
      const q = {
        select(f, opts) { fields = f || "*"; selected = true; options = { ...options, ...opts }; return q },
        eq: (k, v) => attach(k, "=", v),
        neq: (k, v) => attach(k, "<>", v),
        lt: (k, v) => attach(k, "<", v),
        lte: (k, v) => attach(k, "<=", v),
        gt: (k, v) => attach(k, ">", v),
        gte: (k, v) => attach(k, ">=", v),
        contains(k, v) { filters.push(`${col(k)} @> ${param(v)}::jsonb`); return q },
        is(k, v) { if (v !== null) throw new Error("IS_NULL_ONLY"); filters.push(`${col(k)} is null`); return q },
        in(k, list) { filters.push(list.length ? `${col(k)} in (${list.map(param).join(",")})` : "false"); return q },
        or(expression) {
          const alternatives = expression.split(",").map(term => {
            const [key, oper, ...parts] = term.split(".")
            if (oper === "is" && parts.join(".") === "null") return `${col(key)} is null`
            const op = { ilike: "ilike", lt: "<", eq: "=" }[oper]
            if (!op) throw new Error("SYNTHETIC_FILTER_UNSUPPORTED")
            return `${col(key)} ${op} ${param(parts.join("."))}`
          })
          filters.push(`(${alternatives.join(" or ")})`)
          return q
        },
        order(k, { ascending = true } = {}) { order.push(`${col(k)} ${ascending ? "asc" : "desc"}`); return q },
        limit(n) { limit = n; return q },
        abortSignal(s) { signal = s; return q },
        insert(v) { operation = "insert"; payload = v; return q },
        update(v) { operation = "update"; payload = v; return q },
        upsert(v, opts) { operation = "upsert"; payload = v; options = opts || {}; return q },
        maybeSingle: () => exec(true),
        single: () => exec(true),
        then: (resolve, reject) => exec(false).then(resolve, reject),
      }
      return q
    },
  }
}
