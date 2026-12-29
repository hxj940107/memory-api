import { appendFileSync, readFileSync } from "node:fs"

export const SONNET = "anthropic/claude-sonnet-4.6"
export const HAIKU = "anthropic/claude-haiku-5.5"
export const PRICES = Object.freeze({
  [SONNET]: { input: 3, output: 15, write1h: 6 },
  [HAIKU]: { input: 0.1, output: 0.5, write1h: 0.2 },
})
export const WARNING = 8
export const HARD_CAP = 10
export const RESERVE = 0.25

export class EvaluationStop extends Error {
  constructor(code) {
    super(code)
    this.code = code
  }
}

function validCost(n) { return typeof n === "number" && Number.isFinite(n) && n >= 0 }

export function projectedCost({ inputTokens, outputTokens, sonnetCalls, haikuCalls, haikuInput = 6000, haikuOutput = 350, cold = false }) {
  return (
    sonnetCalls * (inputTokens * PRICES[SONNET][cold ? "write1h" : "input"] + outputTokens * 15)
    + haikuCalls * (haikuInput * PRICES[HAIKU][cold ? "write1h" : "input"] + haikuOutput * 0.5)
  ) / 1e6
}

export function openBudget(path, { initialUsage = 0 } = {}) {
  const rows = () => {
    try {
      return readFileSync(path, "utf8").split("\n").filter(Boolean).map(row => JSON.parse(row))
    } catch (error) {
      if (error.code === "ENOENT") return []
      throw new EvaluationStop("BILLING_LEDGER_UNREADABLE")
    }
  }
  const write = row => appendFileSync(path, JSON.stringify(row) + "\n", { mode: 0o600 })
  function state() {
    let actual = 0
    const pending = new Map()
    for (const row of rows()) {
      if (row.kind === "reserve") {
        if (!validCost(row.amount) || pending.has(row.id)) throw new EvaluationStop("BILLING_LEDGER_INVALID")
        pending.set(row.id, row.amount)
      } else if (row.kind === "settle") {
        if (!pending.has(row.id) || !validCost(row.amount)) throw new EvaluationStop("BILLING_LEDGER_INVALID")
        pending.delete(row.id)
        actual += row.amount
      } else throw new EvaluationStop("BILLING_LEDGER_INVALID")
    }
    return { actual: Math.max(initialUsage, actual), pending: [...pending.values()].reduce((a, b) => a + b, 0), uncertain: pending.size > 0 }
  }
  return {
    state,
    reserve(id, bound) {
      const { actual, pending, uncertain } = state()
      if (uncertain) throw new EvaluationStop("UNSETTLED_REQUEST")
      if (!validCost(bound) || actual + pending + bound + RESERVE >= HARD_CAP) throw new EvaluationStop("BUDGET_HARD_CAP")
      if (actual >= WARNING || actual + pending + bound >= WARNING) throw new EvaluationStop("BUDGET_WARNING")
      write({ kind: "reserve", id, amount: bound })
    },
    settle(id, cost) {
      if (!validCost(cost)) throw new EvaluationStop("ACTUAL_COST_MISSING")
      write({ kind: "settle", id, amount: cost })
      if (state().actual >= HARD_CAP) throw new EvaluationStop("PROVIDER_BUDGET_LIMIT")
    },
  }
}

export function estimateRequestBound(body) {
  const price = PRICES[body.model]
  const cap = body.model === SONNET ? 768 : 1800
  const output = body.max_tokens
  if (!price || !Number.isInteger(output) || output < 1 || output > cap) {
    throw new EvaluationStop("UNEXPECTED_MODEL_OR_OUTPUT_CAP")
  }
  // Reserve with byte count rather than a language heuristic, plus framing
  // allowance. Apply the higher 1h cache-write price to the entire input.
  const prompt = Buffer.byteLength(JSON.stringify(body), "utf8") + 2048
  return 0.003 + (prompt * price.write1h + output * price.output) / 1e6
}
