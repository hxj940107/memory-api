import assert from "node:assert/strict"
import { readFileSync } from "node:fs"
import test from "node:test"

process.env.SUPABASE_URL ||= "https://example.supabase.co"
process.env.SUPABASE_SERVICE_ROLE_KEY ||= "test-service-role-key"
process.env.OPENROUTER_API_KEY ||= "test-openrouter-key"
process.env.CRON_SECRET ||= "test-cron-secret-long-enough"

const { default: userStateHandler } = await import("../api/user-state.js")

const createResponse = () => ({
  statusCode: 200,
  body: null,
  status(code) {
    this.statusCode = code
    return this
  },
  json(value) {
    this.body = value
    return value
  },
})

test("OpenRouter credits response includes current-key monthly usage", async () => {
  const originalFetch = globalThis.fetch
  const requestedUrls = []

  globalThis.fetch = async url => {
    requestedUrls.push(String(url))

    if (String(url).endsWith("/credits")) {
      return new Response(JSON.stringify({
        data: { total_credits: 34, total_usage: 31.6 },
      }), { status: 200 })
    }

    return new Response(JSON.stringify({
      data: { usage_monthly: 12.636332 },
    }), { status: 200 })
  }

  try {
    const response = createResponse()
    await userStateHandler({
      method: "GET",
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      query: { user_id: "user", action: "openrouter-credits" },
    }, response)

    assert.equal(response.statusCode, 200)
    assert.equal(response.body.usage_monthly, 12.636332)
    assert.equal(response.body.total_usage, 31.6)
    assert.ok(Math.abs(response.body.balance - 2.4) < 1e-9)
    assert.deepEqual(requestedUrls.sort(), [
      "https://openrouter.ai/api/v1/credits",
      "https://openrouter.ai/api/v1/key",
    ])
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("settings prefers real monthly usage and keeps the local fallback", () => {
  const source = readFileSync("mobile/XiaoC/src/app/settings.tsx", "utf8")

  assert.match(
    source,
    /credits\?\.usage_monthly \?\? summary\.monthCost/,
  )
  assert.match(source, /action: "minimax-voice-usage"/)
  assert.match(source, />MiniMax 语音</)
  assert.match(source, /本月计费字符/)
})

test("credits remain available when current-key usage is unavailable", async () => {
  const originalFetch = globalThis.fetch

  globalThis.fetch = async url => {
    if (String(url).endsWith("/credits")) {
      return new Response(JSON.stringify({
        data: { total_credits: 34, total_usage: 31.6 },
      }), { status: 200 })
    }

    throw new Error("temporary key endpoint failure")
  }

  try {
    const response = createResponse()
    await userStateHandler({
      method: "GET",
      headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
      query: { user_id: "user", action: "openrouter-credits" },
    }, response)

    assert.equal(response.statusCode, 200)
    assert.equal(response.body.total_usage, 31.6)
    assert.equal(response.body.usage_monthly, null)
  } finally {
    globalThis.fetch = originalFetch
  }
})

test("24h chat summary reads a usage projection and counts user rows separately", async t => {
  const requests = []
  t.mock.method(globalThis, "fetch", async (url, options) => {
    const target = new URL(String(url))
    assert.equal(target.pathname, "/rest/v1/messages")
    assert.equal(target.searchParams.get("user_id"), "eq.user")
    requests.push(target.searchParams.get("role"))
    if (options.method === "HEAD") {
      assert.equal(target.searchParams.get("select"), "id")
      return new Response(null, { headers: { "content-range": "0-6/7" } })
    }
    assert.equal(target.searchParams.get("select"), "id,created_at,usage:metadata->llmUsage")
    assert.equal(target.searchParams.get("limit"), "241")
    return new Response(JSON.stringify([{
      id: "synthetic-assistant",
      usage: { model: "fixture", cost: null, requests: [{ cost: 0.03 }, { cost: null }] },
    }]), { status: 200 })
  })
  const response = createResponse()
  await userStateHandler({
    method: "GET",
    headers: { authorization: `Bearer ${process.env.CRON_SECRET}` },
    query: { user_id: "user", action: "chat-usage-summary" },
  }, response)
  assert.equal(response.statusCode, 200)
  assert.deepEqual(requests.sort(), ["eq.assistant", "eq.user"])
  assert.equal(response.body.userMessageCount, 7)
  assert.equal(response.body.requestCount, 2)
  assert.equal(response.body.last24hCost, 0.03)
  assert.equal(response.body.usage.metrics.cost.unknown, 1)
})
