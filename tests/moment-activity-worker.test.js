import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"
import vm from "node:vm"
import { commitProactiveContact, isProactiveContactBoundary, isUnknownProactiveDelivery, readRecentProactiveContacts } from "../lib/proactiveContact.js"
import {
  BACKGROUND_PROCESSING_STALE_MS, getMarkedRetryCount, planBackgroundFailure, stripRetryMarker, withRetryMarker,
} from "../lib/backgroundTaskReliability.js"

const source = readFileSync(new URL("../api/memory.js", import.meta.url), "utf8")
const section = (start, end) => source.slice(source.indexOf(`async function ${start}(`), source.indexOf(`async function ${end}(`))
const worker = [
  section("commitMomentActivity", "ensureAutonomousTreeholeTask"),
  section("saveProactiveMessage", "sendPersistedProactivePush"),
  section("executeMomentPrivateFollowUp", "getMomentInteractionReadAt"),
  section("checkPendingMomentsForXiaoC", "flushSharedContextForConversation"),
].join("\n")

function fixture({ decision = "like_and_comment", loseLike = false, generateComment, otherSourceWins = false } = {}) {
  let now = Date.parse("2026-12-20T08:00:00Z")
  class FixtureDate extends Date {
    constructor(value = now) { super(value) }
    static now() { return now }
  }
  const due = new Date(now - 60_000).toISOString()
  const row = { id: 11, user_id: "fixture", moment_id: "post", status: "pending", updated_at: due, next_check_at: due }
  const moment = { id: "post", user_id: "fixture", text: "合成动态", likes: 0 }
  const stats = { judgments: 0, comments: [], generations: 0, privateMessages: 0, pushes: [] }
  const supabase = {
    from(table) {
      assert.ok(["moment_entries", "moment_xiaoc_activity"].includes(table))
      const target = table === "moment_entries" ? moment : row
      const checks = []
      let writes
      const query = {
        select: () => query,
        eq(key, value) { checks.push(() => target[key] === value); return query },
        lte(key, value) { checks.push(() => target[key] <= value); return query },
        order: () => query,
        limit: () => query,
        update(values) { writes = values; return query },
        async maybeSingle() {
          if (!checks.every(match => match())) return { data: null }
          if (writes) Object.assign(target, writes)
          return { data: { ...target } }
        },
        then(resolve, reject) {
          return query.maybeSingle().then(({ data }) => ({ data: data ? [data] : [] })).then(resolve, reject)
        },
      }
      return query
    },
    async rpc(name, input) {
      if (name === "xiaoc_read_proactive_contacts") return { data: { contacts: [], latest_user_id: null, latest_contact_id: null } }
      const coordinated = name === "xiaoc_commit_proactive_contact"
      assert.ok(coordinated || name === "xiaoc_commit_moment_activity")
      const { p_user_id: owner, p_claimed_at: claim, p_content: content } = input
      const id = coordinated ? input.p_work_id : input.p_activity_id
      const action = coordinated ? input.p_source : input.p_action
      assert.equal(id, row.id)
      assert.equal(owner, row.user_id)
      if (row.status !== "processing" || row.updated_at !== claim) return { data: { status: "stale" } }
      if (action === "like") {
        if (row.liked_at) return { data: { status: "already_applied" } }
        moment.likes += 1
        row.liked_at = claim
        if (loseLike) return { error: { code: "fixture_lost_response" } }
        return { data: { status: "applied" } }
      }
      if (action === "comment") {
        if (row.comment_id) return { data: { status: "already_applied", id: row.comment_id } }
        stats.comments.push(content)
        row.comment_id = "comment"
        return { data: { status: "applied", id: row.comment_id } }
      }
      assert.equal(action, coordinated ? "moment_private_follow_up" : "private_follow_up")
      if (row.private_follow_up_message_id) return { data: { status: "already_applied", id: row.private_follow_up_message_id } }
      if (content === null) return { data: { status: "ready" } }
      assert.equal(coordinated, true)
      if (otherSourceWins) return { data: { status: "contact_advanced" } }
      stats.privateMessages += 1
      row.private_follow_up_message_id = "private"
      return { data: { status: "applied", id: row.private_follow_up_message_id } }
    },
  }
  const run = vm.runInNewContext(`${worker}\ncheckPendingMomentsForXiaoC`, {
    supabase, Date: FixtureDate, BACKGROUND_PROCESSING_STALE_MS, getMarkedRetryCount, planBackgroundFailure,
    stripRetryMarker, withRetryMarker,
    commitProactiveContact, isProactiveContactBoundary, isUnknownProactiveDelivery, readRecentProactiveContacts,
    judgeXiaoCMomentActivity: async () => { stats.judgments += 1; return { decision, reason: "fixture" } },
    parseMomentImage: () => ({}),
    generateXiaoCCommentForUserMoment: async () => {
      stats.generations += 1
      return generateComment ? generateComment(stats.generations) : "合成评论"
    },
    generateMomentPrivateFollowUpMessage: async () => { stats.generations += 1; return "合成私聊" },
    getLastConversationId: async () => "fixture-window",
    sendPersistedProactivePush: async ({ messageId }) => stats.pushes.push(messageId),
    console: { error() {} }, privateErrorFields: error => ({ code: error.code }),
  })
  return { run, row, moment, stats, advance: minutes => { now += minutes * 60_000 } }
}

test("worker retries only the uncommitted action after the like response is lost", async () => {
  const f = fixture({ loseLike: true })
  assert.equal((await f.run()).failed, 1)
  assert.equal(f.row.status, "pending")
  assert.equal(f.moment.likes, 1)
  assert.equal(getMarkedRetryCount(f.row.decision_reason), 1)
  assert.equal((await f.run()).checked, 0)
  f.advance(6)
  assert.equal((await f.run()).completed, 1)
  assert.equal(f.row.status, "completed")
  assert.equal(f.moment.likes, 1)
  assert.equal(f.stats.judgments, 1)
  assert.deepEqual(f.stats.comments, ["合成评论"])
})

test("a stale worker cannot commit its generated comment or overwrite the new claim", async () => {
  let markStarted, releaseFirst
  const firstStarted = new Promise(resolve => { markStarted = resolve })
  const firstComment = new Promise(resolve => { releaseFirst = resolve })
  const f = fixture({ generateComment: attempt => {
    if (attempt === 1) { markStarted(); return firstComment }
    return "新 worker 的评论"
  } })
  const first = f.run()
  await firstStarted
  f.advance(16)
  assert.equal((await f.run()).completed, 1)
  releaseFirst("旧 worker 的迟到评论")
  assert.equal((await first).completed, 0)
  assert.equal(f.row.status, "completed")
  assert.equal(f.moment.likes, 1)
  assert.deepEqual(f.stats.comments, ["新 worker 的评论"])
})

test("a private Moment reply pushes only on a newly committed delivery", async () => {
  const f = fixture({ decision: "private_follow_up" })
  assert.equal((await f.run()).completed, 1)
  f.row.status = "pending" // Re-enter with the durable receipt still present.
  f.advance(1)
  assert.equal((await f.run()).completed, 1)
  assert.equal(f.stats.generations, 1)
  assert.equal(f.stats.privateMessages, 1)
  assert.deepEqual(f.stats.pushes, ["private"])
})

test("a private Moment displaced by another contact during generation does not run the model again", async () => {
  const f = fixture({ decision: "private_follow_up", otherSourceWins: true })
  await f.run()
  assert.equal(f.row.status, "skipped")
  assert.equal(f.row.decision_reason, "contact_advanced")
  f.advance(16)
  await f.run()
  assert.equal(f.stats.generations, 1)
  assert.equal(f.stats.privateMessages, 0)
  assert.deepEqual(f.stats.pushes, [])
})
