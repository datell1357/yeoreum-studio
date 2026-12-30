import { test } from 'node:test'
import assert from 'node:assert/strict'
import { checkedMasks, editRange, groupChanges, locateChange } from '../src/production/changes.ts'

test('다섯 항목이 겹치는 프레임을 전체에서 한 번만 센다', () => {
  const masks = Object.freeze([1, 2, 4, 8, 16, 31, 0, 5])
  const all = groupChanges(masks, 'all')
  assert.deepEqual(all.counts, { all: 7, video: 3, audio: 2, ko: 3, en: 2, ja: 2 })
  assert.equal(all.count, 7)
  assert.deepEqual(all.ranges, [{ start: 0, end: 5 }, { start: 7, end: 7 }])
  for (const [key, indices] of Object.entries({
    video: [0, 5, 7], audio: [1, 5], ko: [2, 5, 7], en: [3, 5], ja: [4, 5],
  })) {
    const found = groupChanges(masks, key)
    assert.equal(found.count, indices.length)
    assert.deepEqual(found.counts, all.counts)
    assert.deepEqual(found.ranges.flatMap(({ start, end }) =>
      Array.from({ length: end - start + 1 }, (_, i) => start + i)
    ), indices)
  }
})

test('164프레임 중 수정 범위 60~79 양 끝을 빼고 59와 80은 남긴다', () => {
  const masks = Array(164).fill(0)
  masks.fill(6, 59, 81)
  masks[58] = masks[81] = 1
  const exclude = editRange('60', '79', 164)
  assert.deepEqual(exclude, { start: 60, end: 79 })
  assert.equal(groupChanges(masks, 'ko').count, 22)
  assert.deepEqual(groupChanges(masks, 'ko', exclude), {
    count: 2,
    counts: { all: 4, video: 2, audio: 2, ko: 2, en: 0, ja: 0 },
    ranges: [{ start: 59, end: 59 }, { start: 80, end: 80 }],
  })
  assert.deepEqual(groupChanges(masks, 'all', exclude).ranges, [
    { start: 58, end: 59 }, { start: 80, end: 81 },
  ])
  assert.equal(groupChanges(masks, 'all').count, 24)
})

test('필터를 적용한 뒤에만 연결하고 한 프레임 수정도 구간을 나눈다', () => {
  const masks = [1, 3, 1, 2, 1]
  assert.deepEqual(groupChanges(masks, 'all').ranges, [{ start: 0, end: 4 }])
  assert.deepEqual(groupChanges(masks, 'video', editRange('1', '1', 5)).ranges, [
    { start: 0, end: 0 }, { start: 2, end: 2 }, { start: 4, end: 4 },
  ])
  assert.equal(groupChanges(masks, 'all', editRange('0', '4', 5)).count, 0)
  assert.equal(groupChanges([31], 'ja', editRange('0', '0', 1)).count, 0)
})

test('0번, 구간 끝, 사이 공백과 마지막 번호에서 이웃 구간의 시작으로 이동한다', () => {
  const { ranges } = groupChanges([1, 2, 0, 4, 0, 0, 8], 'all')
  for (const [index, current, prev, next] of [
    [0, 0, undefined, 3], [1, 0, undefined, 3], [2, -1, 0, 3],
    [3, 1, 0, 6], [5, -1, 3, 6], [6, 2, 3, undefined],
  ]) {
    assert.deepEqual(locateChange(ranges, index), { current, prev, next })
  }
  const one = groupChanges([0, 31, 0], 'all').ranges
  assert.deepEqual(locateChange(one, 0), { current: -1, prev: undefined, next: 1 })
  assert.deepEqual(locateChange(one, 2), { current: -1, prev: 1, next: undefined })
})

test('일치한 출력과 필터에만 차이가 없는 출력을 구분한다', () => {
  const same = groupChanges(checkedMasks({ frames: 1, masks: [0] }, 1), 'all')
  assert.equal(same.counts.all, 0)
  assert.deepEqual(same.ranges, [])
  assert.deepEqual(locateChange(same.ranges, 0), { current: -1, prev: undefined, next: undefined })
  const sound = groupChanges([2], 'video')
  assert.equal(sound.count, 0)
  assert.equal(sound.counts.all, 1)
})

test('빈 입력, 역순, 음수, 소수, 지수와 출력 길이를 넘는 수정 범위를 거부한다', () => {
  for (const [start, end] of [
    ['', '1'], ['0', ''], [' ', '1'], ['2', '1'], ['-1', '1'],
    ['1.5', '2'], ['0', '1e2'], ['0', '164'], ['0', 'NaN'],
  ]) assert.equal(editRange(start, end, 164), null)
  assert.deepEqual(editRange('0', '163', 164), { start: 0, end: 163 })
})

test('길이 불일치, 누락과 알 수 없는 비트를 일치로 처리하지 않는다', () => {
  for (const report of [
    null, {}, { frames: 2, masks: [1] }, { frames: 1, masks: [1, 0] },
    { frames: 2, masks: '00' }, { frames: 2, masks: Array(2) },
    ...[-1, 32, 1.5, NaN, null, '1'].map((v) => ({ frames: 2, masks: [0, v] })),
  ]) assert.throws(() => checkedMasks(report, 2), /프레임|판독/)
  assert.throws(() => checkedMasks({ frames: 0, masks: [] }, 0), /프레임/)
})

test('30분 길이에서 맨 앞과 맨 끝의 한 프레임 차이를 보존한다', () => {
  const masks = Array(43200).fill(0)
  masks[0] = 16
  masks[43199] = 31
  const report = checkedMasks({ frames: masks.length, masks }, 43200)
  const found = groupChanges(report, 'ja', editRange('1', '43198', 43200))
  assert.deepEqual(found.ranges, [{ start: 0, end: 0 }, { start: 43199, end: 43199 }])
  assert.equal(found.count, 2)
})
