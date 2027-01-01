import { createInterface } from "node:readline"
import { MODEL_USAGE_LOG_PREFIX, summarizeModelRequests } from "../lib/modelUsage.js"

const days = Number(process.argv[2] ?? 7)
if (!Number.isInteger(days) || days < 1 || days > 30) throw new Error("Specify a window of 1 to 30 days")
const until = Date.now()
const since = until - days * 86400000
const seen = new Set()
const events = []

for await (const line of createInterface({ input: process.stdin, crlfDelay: Infinity })) {
  try {
    let message = line
    if (line.startsWith("{")) message = JSON.parse(line).message
    if (typeof message !== "string" || !message.startsWith(MODEL_USAGE_LOG_PREFIX)) continue
    const event = JSON.parse(message.slice(MODEL_USAGE_LOG_PREFIX.length))
    const at = Date.parse(event.at)
    if (!Number.isFinite(at) || at < since || at > until || !event.event_id || seen.has(event.event_id)) continue
    seen.add(event.event_id)
    events.push(event)
  } catch {
    // A truncated or foreign log line cannot provide a reliable usage event.
  }
}

function breakdown(rows, dimensions) {
  const groups = new Map()
  for (const event of rows) {
    const key = JSON.stringify(dimensions.map(get => get(event)))
    if (!groups.has(key)) groups.set(key, [])
    groups.get(key).push(event)
  }
  return [...groups].map(([key, rows]) => ({ key: JSON.parse(key), ...summarizeModelRequests(rows) }))
}

const provider = event => event.provider
const model = event => event.model
const resolved = event => event.resolved_model
const route = event => event.route_provider
const purpose = event => event.request_purpose
console.log(JSON.stringify({
  since: new Date(since).toISOString(),
  until: new Date(until).toISOString(),
  observed: summarizeModelRequests(events),
  byPurposeAndRoute: breakdown(events, [purpose, provider, model, resolved, route]),
  chatCache: breakdown(events.filter(event => event.cache), [
    event => event.revision, purpose, model, resolved, route,
    event => event.cache.bp1_requested, event => event.cache.bp2_requested,
    event => event.cache.first_user_turn_in_window, event => event.cache.prior_metered_reply_in_window,
    event => event.cache.gap_bucket,
    event => event.cache.model_changed_in_window, event => event.cache.core_created_since_reply,
    event => event.cache.summary_updated_since_reply, event => event.cache.history_epoch_position,
  ]),
}, null, 2))
