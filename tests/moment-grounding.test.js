import test from 'node:test'
import assert from 'node:assert/strict'
import { isMomentSourceGrounded, isMomentImageGrounded } from '../lib/momentNarration.js'

test('matching IDs alone cannot admit conflicting toast content', () => {
  const assessment = { source_ref: 'album-68', image_ref: 'album-68', source_consistent: false,
    same_event: false, evidence: '正文榴莲吐司，照片描述芋泥吐司' }
  assert.equal(isMomentSourceGrounded(assessment, 'album-68'), false)
  assert.equal(isMomentImageGrounded(assessment, 'album-68'), false)
})
test('missing assessment fails closed and evidence must bind the selected source', () => {
  assert.equal(isMomentSourceGrounded(null, 'album-68'), false)
  assert.equal(isMomentImageGrounded(null, 'album-68'), false)
  const assessment = { source_ref: 'album-68', image_ref: 'album-68', source_consistent: true,
    same_event: true, evidence: '同一张照片的芋泥吐司' }
  assert.equal(isMomentSourceGrounded(assessment, 'album-68'), true)
  assert.equal(isMomentSourceGrounded(assessment, 'album-67'), false)
  assert.equal(isMomentImageGrounded(assessment, 'album-68'), true)
  assert.equal(isMomentImageGrounded(assessment, 'album-67'), false)
})
