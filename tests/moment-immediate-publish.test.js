import test from 'node:test'
import assert from 'node:assert/strict'
import fs from 'node:fs'
import vm from 'node:vm'

const chat = fs.readFileSync('api/chat.js', 'utf8')
const worker = fs.readFileSync('api/memory.js', 'utf8')
function loadFunction(source, name) {
  const start = source.indexOf(`function ${name}(`)
  const end = source.indexOf('\n}', start) + 2
  return vm.runInNewContext(`(${source.slice(start, end)})`)
}
test('autonomous publication has no delay or morning shift at any hour', () => {
  const publishAt = loadFunction(worker, 'getAutonomousMomentPublishAfter')
  for (const iso of ['2026-12-21T16:30:00Z', '2026-12-21T00:00:00Z', '2026-12-21T13:00:00Z']) {
    assert.equal(publishAt(new Date(iso)), new Date(iso).toISOString())
  }
})
test('chat candidates are immediately eligible', () => {
  const publishAt = loadFunction(chat, 'getMomentCandidatePublishAfter')
  const before = Date.now()
  assert.ok(new Date(publishAt()).getTime() >= before)
  assert.ok(new Date(publishAt()).getTime() <= Date.now())
})
test('publication skips rate-limited and legacy delayed candidates rather than queueing', () => {
  const source = worker.slice(worker.indexOf('async function checkPendingMomentCandidates'), worker.indexOf('async function checkPendingMomentsForXiaoC'))
  assert.match(source, /发布频率限制，本次不排队/)
  assert.match(source, /旧延迟候选不再补发/)
  assert.doesNotMatch(source, /isMomentQuietHours|getNextMomentMorning|deferUntil/)
})
