import assert from "node:assert/strict"
import {
  createSummarySegment,
  mergeCompressedSummarySegments,
  sanitizeSummaryEvidence,
  selectOldestSegmentsForCompression,
  selectSummarySegmentsForPrompt,
  selectUnsummarizedOutsideRecent,
  shouldCompressSummarySegments,
} from "../lib/summarySegments.js"
import { SUMMARY_SYSTEM_PROMPT } from "../lib/summaryPrompt.js"

function message(id, role, content) {
  return { id: String(id), role, content, created_at: `2026-08-21T00:00:${String(id).padStart(2, "0")}.000Z` }
}

{
  const later = "2026-08-21T00:00:03.000Z"
  const original = "她希望我叫她旧称呼。"
  const unrelated = "两人此前一起拼过一张合成拼图。"
  const qualified = `过去：${original}`
  const paragraph = `${original} 她也给过另一个提示。`
  const segment = createSummarySegment({
    id: "before-correction",
    content: [original, unrelated, qualified, paragraph].join("\n\n"),
    messages: [message(1, "user", "合成旧证据"), message(2, "assistant", "合成接话")],
  })
  const fact = { source_message_id: "1", content: original, replaced_before: later }
  const render = (input, facts) => selectSummarySegmentsForPrompt([input], [], 1600, {
    supersededFacts: facts,
  }).content
  assert.equal(render(segment, [fact]), [unrelated, qualified, paragraph].join("\n\n"))
  assert.equal(segment.content, [original, unrelated, qualified, paragraph].join("\n\n"))
  for (const input of [
    { ...segment, covered_message_ids: ["2"] },
    { ...segment, covered_message_ids: [] },
    { ...segment, covered_until: later },
    { ...segment, covered_until: null },
  ]) {
    assert.equal(render(input, [fact]), input.content)
  }
  assert.equal(render(segment, [{ ...fact, content: paragraph }]), segment.content)
  assert.equal(render(segment, []), segment.content)
  const namedSections = [
    "【她明确说过】", `- ${original}`, `- ${unrelated}`, "【小C说过或做过】", `- ${original}`,
  ]
  assert.equal(render({ ...segment, content: namedSections.join("\n") }, [fact]),
    namedSections.filter((_, index) => index !== 1).join("\n"))
  const nested = [namedSections[0], namedSections[1], "  - 时间为合成对话当日", namedSections[2]].join("\n")
  assert.equal(render({ ...segment, content: nested }, [fact]), nested)
  assert.equal(render({ ...segment, content: `${original}\n在合成测试发生时。` }, [fact]),
    `${original}\n在合成测试发生时。`)
  const matchingSourceCopy = { ...segment, id: "copy", covered_message_ids: ["2", "1"] }
  const otherSource = { ...segment, id: "other-source", covered_message_ids: ["59"] }
  const otherTime = { ...segment, id: "other-time", covered_until: later }
  assert.deepEqual(
    selectSummarySegmentsForPrompt([segment, matchingSourceCopy, otherSource, otherTime], [], 1600)
      .segments.map(item => item.id),
    ["copy", "other-source", "other-time"]
  )
}

// 5. Segment provenance covers exact source message IDs and checkpoint.
{
  const source = [message(1, "user", "第一件事"), message(2, "assistant", "接住第一件事")]
  const segment = createSummarySegment({
    id: "segment-1",
    content: "第一段摘要",
    messages: source,
    createdAt: "2026-08-22T00:00:00.000Z",
  })
  assert.deepEqual(segment.covered_message_ids, ["1", "2"])
  assert.equal(segment.covered_until, source[1].created_at)
  assert.equal(segment.version, 1)
}

// 6, 8. Only uncovered messages outside recent are eligible for a new segment.
{
  const messages = [
    message(1, "user", "已经总结"),
    message(2, "assistant", "尚未总结且已离开 recent"),
    message(3, "user", "仍在 recent"),
  ]
  const segments = [{
    id: "old",
    version: 1,
    content: "旧摘要",
    covered_message_ids: ["1"],
    covered_until: messages[0].created_at,
    created_at: "2026-08-22T00:00:00.000Z",
  }]
  assert.deepEqual(
    selectUnsummarizedOutsideRecent(messages, segments, ["3"]).map(item => item.id),
    ["2"]
  )
}

// 7. Partial overlap preserves the whole summary; raw evidence takes priority.
{
  const result = selectSummarySegmentsForPrompt([{
    id: "overlap",
    version: 1,
    content: "不能与 recent 重复加权",
    covered_message_ids: ["10", "11"],
    covered_until: "2026-08-21T00:00:11.000Z",
    created_at: "2026-08-22T00:00:00.000Z",
  }], ["11"], 1000)
  assert.ok(result.content.includes("不能与 recent 重复加权"))
  assert.deepEqual(result.partialOverlapIds, ["overlap"])
}

// 9. A one-off assistant joke/error is not promoted as summary evidence.
{
  const source = [
    message(1, "assistant", "我之前其实从来没说过这句话，我刚才说错了。"),
    message(2, "user", "换个话题吧"),
  ]
  assert.deepEqual(sanitizeSummaryEvidence(source).map(item => item.id), ["2"])
}

// 10. Old segments compress once over budget and retain union coverage.
{
  const segments = Array.from({ length: 9 }, (_, index) => ({
    id: `s${index + 1}`,
    version: 1,
    content: `摘要${index + 1}`,
    covered_message_ids: [String(index * 2 + 1), String(index * 2 + 2)],
    covered_until: `2026-08-21T00:00:${String(index + 1).padStart(2, "0")}.000Z`,
    created_at: "2026-08-22T00:00:00.000Z",
  }))
  assert.equal(shouldCompressSummarySegments(segments), true)
  const oldest = selectOldestSegmentsForCompression(segments)
  const compressed = mergeCompressedSummarySegments(oldest, "更粗粒度的旧历史", {
    id: "compressed",
    createdAt: "2026-08-23T00:00:00.000Z",
  })
  assert.deepEqual(
    [...compressed.covered_message_ids].sort((a, b) => Number(a) - Number(b)),
    oldest.flatMap(item => item.covered_message_ids)
  )
  assert.equal(compressed.covered_until, oldest.at(-1).covered_until)
}

assert.match(SUMMARY_SYSTEM_PROMPT, /Summary 不是 Active Context/)
assert.match(SUMMARY_SYSTEM_PROMPT, /不得替当前对话决定注意力/)
assert.match(SUMMARY_SYSTEM_PROMPT, /【仍在进行或等待的事实】/)
assert.doesNotMatch(SUMMARY_SYSTEM_PROMPT, /【待接住】/)
assert.match(SUMMARY_SYSTEM_PROMPT, /正在等结果.*可以记录她正在等待/)

console.log("summary segment tests passed")
