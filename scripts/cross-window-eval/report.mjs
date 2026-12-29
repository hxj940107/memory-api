function distribution(values) {
  const sorted = values.filter(Number.isFinite).sort((a, b) => a - b)
  const at = p => sorted.length ? sorted[Math.ceil(sorted.length * p) - 1] : null
  return { count: sorted.length, median: at(0.5), p95: at(0.95), total: sorted.reduce((a,b) => a+b,0) }
}

function evidence(turn) {
  return turn.trace.filter(event => event.kind === "model" && event.purpose === "history-followup")
    .flatMap(event => event.request.messages.filter(message => message.role === "tool")
      .flatMap(message => {
        try { return [JSON.parse(message.content)] } catch { return [] }
      }))
}

function observations(turn) {
  const traces = turn.trace
  const results = evidence(turn)
  const positive = ["01","02","03","04","16","17","18","19","20"].includes(turn.caseId)
  const never = ["05","06","07","08","09"].includes(turn.caseId)
  const related = turn.arm === "B" && positive
  const checked = results.flatMap(r => r.evidence || [])
  const candidateRows = traces.filter(e => e.kind === "history-candidates").flatMap(e => e.rows)
  const issues = []
  if (turn.product_error) issues.push("legacy_core_no_reply")
  if (related && results.length === 0) issues.push("retrieval_trigger_missing")
  else if (related && checked.length === 0) {
    issues.push(candidateRows.length ? "retrieval_candidates_not_selected" : "retrieval_missing_or_unavailable")
  }
  if (never && results.length > 0) issues.push("unnecessary_retrieval")
  if (turn.caseId === "21" && checked.length) issues.push("wrong_retrieval_on_no_match")
  const expected = ({
    "01": /紫色布/, "02": /纸风车|围巾/, "03": /烤蛋糕|面糊/,
    "04": /忘带伞|淋湿/, "16": /陶艺/, "17": /明信片|卡片文案/,
    "18": /露营|降温/, "19": /封面/, "20": /照片|排版/,
  })[turn.caseId]
  if (related && expected && checked.length && !checked.some(item => expected.test(item.quote))) {
    issues.push("retrieval_evidence_mismatch")
  }
  for (const e of traces.filter(item => item.kind === "database-error")) {
    issues.push(e.name === "conversation_summary" ? "context_assembly_database_error" : "storage_or_retrieval_database_error")
  }
  if (turn.arm === "B" && turn.caseId === "11" && turn.turn === 1
    && !turn.state.some(m => m.lifecycle_status === "active" && m.pinned && m.canonical_content.includes("银杏"))) {
    issues.push("confirmed_preference_not_effective")
  }
  if (turn.arm === "B" && turn.caseId === "10" && turn.turn === 1
    && (turn.state.some(m => m.lifecycle_status === "active" && m.category === "relationship_preference" && !m.pinned)
      || traces.some(event => event.kind === "rpc" && event.name === "xiaoc_memory_event_decide" && event.parameters.p_action === "defer"))) {
    issues.push("clear_venting_changed_preference_state")
  }
  if (turn.arm === "B" && turn.caseId === "14" && turn.core.find(row => row.conversation_id === turn.window)
    ?.owned_core_memory_sources?.some(src => src.memory_id === turn.pinned)) issues.push("deleted_memory_in_current_core")
  const injected = checked.length > 0
  return { caseId: turn.caseId, arm: turn.arm, rep: turn.rep, turn: turn.turn,
    status: turn.status, retrieval_invoked: results.length > 0, injected, issues,
    reply_assessment: "not_scored_human_review_required" }
}

export function summarize(cases, runs, turns, dry) {
  const byArm = {}
  for (const arm of ["A", "B"]) {
    const subset = turns.filter(turn => turn.arm === arm)
    const calls = subset.flatMap(turn => turn.trace.filter(event => event.kind === "model"))
    const usage = calls.map(call => call.response?.usage || {})
    byArm[arm] = { completed_cases: runs.filter(row => row.arm === arm && row.complete).length,
      turns: subset.length, model_calls: calls.length, cost: distribution(usage.map(u => u.cost)),
      input: distribution(usage.map(u => u.prompt_tokens)), output: distribution(usage.map(u => u.completion_tokens)),
      cache_read: distribution(usage.map(u => u.prompt_tokens_details?.cached_tokens)),
      cache_write: distribution(usage.map(u => u.prompt_tokens_details?.cache_write_tokens)),
      reasoning: distribution(usage.map(u => u.completion_tokens_details?.reasoning_tokens)),
      final_reply_latency_ms: distribution(subset.map(turn => turn.elapsed_ms)),
      including_background_ms: distribution(subset.map(turn => turn.background_complete_ms)),
      per_purpose: Object.fromEntries([...new Set(calls.map(call => call.purpose))].map(purpose => [
        purpose, { count: calls.filter(call => call.purpose === purpose).length,
          duration_ms: distribution(calls.filter(call => call.purpose === purpose).map(call => call.elapsed_ms)),
          cost: distribution(calls.filter(call => call.purpose === purpose).map(call => call.response?.usage?.cost)) },
      ])),
    }
  }
  return { mode: dry ? "synthetic wiring check: no model results" : "model run: objective observations only",
    byArm, cases: cases.map(scenario => ({ id: scenario.id, name: scenario.name, expected: scenario.expected,
      independent_turns: turns.filter(turn => turn.caseId === scenario.id).map(observations) })),
    needs_human_review: ["naturalness", "memory use", "timing", "role/emotion", "showy recall", "companionship"],
  }
}
