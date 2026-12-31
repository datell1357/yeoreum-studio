import { test } from 'node:test'
import assert from 'node:assert/strict'
import { firstUsable, readLimit, savedRange, tailRequest, usage } from './ReviewRange.ts'
import { advance, samples } from './frames.ts'

const meta = { id: 't', left: 60, count: 60, right: 72, proof: 'proof', hash: 'source' }

test('공통 끝에서 멈추고 미대조 마지막은 명시적 탐색이나 실제 재생 때만 읽는다', () => {
  for (const right of [61, 72, 14400]) {
    const proof = { ...meta, right }
    assert.equal(readLimit(proof, 59), 60)
    assert.equal(advance(59, right, 1), 60)
    for (let i = 60; i < right - 1; i++) assert.equal(readLimit(proof, i), right - 1)
    assert.equal(readLimit(proof, right - 1), right)
    assert.equal(samples(right, true).at(-1), right - 1)
  }
  assert.equal(readLimit({ ...meta, count: 42, right: 42 }, 0), 42)
})

test('실제 끝 확인과 사용자의 선택을 구분하고 비교 가능한 영상만 판정한다', () => {
  assert.equal(tailRequest(meta, null, 'receipt'), null)
  assert.equal(tailRequest(meta, 'include', null), null)
  assert.deepEqual(tailRequest(meta, 'include', 'receipt'), {
    choice: 'include',
    receipt: 'receipt',
    frame: 71,
  })
  assert.deepEqual(tailRequest(meta, 'exclude', 'receipt'), { choice: 'exclude' })
  assert.deepEqual(tailRequest(meta, 'exclude', null), { choice: 'exclude' })
  assert.equal(tailRequest({ ...meta, left: 0 }, 'include', 'receipt'), null)
  assert.equal(tailRequest({ ...meta, right: 60 }, 'include', 'receipt'), null)
})

test('앞 12프레임을 한 번만 빼고 원본 축의 마지막 번호와 수량을 함께 표시한다', () => {
  for (const model of ['Kling 4.5', '클링 AI V4_5', 'kling-video-4-5']) {
    assert.equal(usage(firstUsable(model), meta.count), '12~59번 · 48프레임')
    assert.equal(usage(firstUsable(model), meta.right), '12~71번 · 60프레임')
  }
  for (const model of ['Kling 4.50', 'Kling 4', 'nonkling4.5', '']) assert.equal(firstUsable(model), 0)
  assert.equal(usage(0, 42), '0~41번 · 42프레임')
  assert.equal(usage(12, 12), '사용 구간 없음')
})

test('구형 판정이나 다른 테이크·발행판의 선택은 미대조 포함으로 표시하지 않는다', () => {
  const range = {
    id: 'r',
    proof: meta.proof,
    hash: meta.hash,
    version: 'v',
    choice: 'include',
    common: 60,
    right: 72,
    end: 72,
    last: { frame: 71, hash: 'a'.repeat(64) },
  }
  const take = { id: 't', hash: meta.hash, status: 'passed', scores: { proof: meta.proof, range } }
  assert.equal(savedRange(take, 'v', meta), range)
  assert.equal(savedRange({ ...take, scores: {} }, 'v', meta), null)
  assert.equal(savedRange({ ...take, scores: { proof: 'expired', range } }, 'v', meta), null)
  assert.equal(savedRange(take, 'v2', meta), null)
  for (const delta of [
    { id: 't2' },
    { proof: 'changed' },
    { hash: 'changed' },
    { count: 59 },
    { right: 73 },
    { needsReview: true },
  ])
    assert.equal(savedRange(take, 'v', { ...meta, ...delta }), null)
  for (const delta of [
    { end: 60 },
    { last: undefined },
    { choice: 'common' },
    { last: { ...range.last, frame: 70 } },
  ])
    assert.equal(
      savedRange({ ...take, scores: { ...take.scores, range: { ...range, ...delta } } }, 'v', meta),
      null
    )
})
