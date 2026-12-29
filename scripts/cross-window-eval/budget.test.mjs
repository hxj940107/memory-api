import assert from "node:assert/strict"
import { join } from "node:path"
import { mkdtempSync, rmSync } from "node:fs"
import test from "node:test"
import { SONNET, HAIKU, openBudget, estimateRequestBound, projectedCost } from "./budget.mjs"

function journal(t) {
  const dir = mkdtempSync(join(process.cwd(), "budget-test-"))
  t.after(() => rmSync(dir, { recursive: true }))
  return join(dir, "billing.jsonl")
}

test("one in-flight request blocks another; ledger survives reopening", t => {
  const path = journal(t)
  const b = openBudget(path)
  b.reserve("first", 0.2)
  assert.throws(() => openBudget(path).reserve("after-restart", 0.1), { code: "UNSETTLED_REQUEST" })
  b.settle("first", 0.05)
  assert.deepEqual(openBudget(path).state(), { actual: 0.05, pending: 0, uncertain: false })
})

test("stops before projected $8, and never reserves into $10 minus contingency", t => {
  const path = journal(t)
  const b = openBudget(path)
  b.reserve("first", 7.9)
  b.settle("first", 7.88)
  assert.throws(() => b.reserve("warning", 0.13), { code: "BUDGET_WARNING" })
  assert.throws(() => b.reserve("hard-cap", 1.87), { code: "BUDGET_HARD_CAP" })
  assert.equal(b.state().actual, 7.88)
})

test("unknown charges leave a hold instead of becoming zero", t => {
  const b = openBudget(journal(t))
  b.reserve("unknown", 0.03)
  assert.throws(() => b.settle("unknown", null), { code: "ACTUAL_COST_MISSING" })
  assert.throws(() => b.reserve("next", 0.03), { code: "UNSETTLED_REQUEST" })
})

test("fixed Sonnet/Haiku budgets count cache write and reject other models or oversized outputs", () => {
  const request = { model: SONNET, messages: [{ role: "user", content: "合成对话" }], max_tokens: 768 }
  assert.ok(estimateRequestBound(request) > 0)
  assert.ok(estimateRequestBound({ ...request, model: HAIKU, max_tokens: 1800 }) > 0)
  assert.throws(() => estimateRequestBound({ ...request, model: "anthropic/claude-sonnet-5.5" }))
  assert.throws(() => estimateRequestBound({ ...request, max_tokens: 769 }))
  assert.ok(projectedCost({ inputTokens: 12000, outputTokens: 350, sonnetCalls: 10, haikuCalls: 0, cold: true })
    > projectedCost({ inputTokens: 12000, outputTokens: 350, sonnetCalls: 10, haikuCalls: 0 }))
})
