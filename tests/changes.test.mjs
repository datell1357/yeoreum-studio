import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  checkedAlignment, checkedMasks, checkedPair, checkedReport, comparisonRequest, editRange, editReason, filtersFor,
  framesAt, groupChanges, locateChange, positionOf,
} from '../src/production/changes.ts'

test('다섯 항목이 겹치는 프레임을 전체에서 한 번만 센다', () => {
  const masks = Object.freeze([1, 2, 4, 8, 16, 31, 0, 5])
  const all = groupChanges(masks, 'all')
  assert.deepEqual(all.counts, { all: 7, video: 3, audio: 2, ko: 3, en: 2, ja: 2, added: 0, removed: 0 })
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
    counts: { all: 4, video: 2, audio: 2, ko: 2, en: 0, ja: 0, added: 0, removed: 0 },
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

test('같은 길이는 기존 요청을 유지하고 길이가 다르거나 원본 대조를 선택한 경우에만 aligned를 보낸다', () => {
  const current = { id: 3, hash: 'a', frames: 164, file: '현재.mp4' }
  const prior = { id: 2, hash: 'b', frames: 164, file: '기준.mp4' }
  const fixed = { rev: 4, current: { id: 3, hash: 'a' }, prior: { id: 2, hash: 'b' } }
  assert.deepEqual(comparisonRequest(4, current, prior, false), fixed)
  for (const frames of [160, 164, 168]) {
    assert.deepEqual(comparisonRequest(4, { ...current, frames }, prior, frames === 164), { ...fixed, aligned: true })
  }
  assert.deepEqual(filtersFor(false).map((f) => f.key), ['all', 'video', 'audio', 'ko', 'en', 'ja'])
  assert.deepEqual(filtersFor(true).slice(-2).map((f) => f.key), ['added', 'removed'])
  assert.deepEqual(framesAt(undefined, 0), { current: 0, prior: 0 })
  assert.equal(positionOf(undefined, 163), 163)
})

test('같은 길이여도 첫 기록 비교 요청부터 원본 기준을 켜고 같은 번호 검사에는 출력만 받는다', () => {
  const current = { id: 3, hash: 'a', frames: 2, file: '현재.mp4' }
  const prior = { id: 2, hash: 'b', frames: 2, spans: [] }
  const quick = comparisonRequest(4, current, prior, false, 'compare_edits')
  assert.deepEqual(quick, { rev: 4, current: { id: 3, hash: 'a' }, prior: { id: 2, hash: 'b' }, aligned: true })
  assert.deepEqual(comparisonRequest(4, current, prior, quick.aligned, 'compare_outputs'), quick)
  const fixed = { frames: 2, masks: [0, 31] }
  assert.deepEqual(checkedReport(fixed, 2, 2, false, 'compare_outputs').views, [{ key: 'output', values: [0, 31] }])
  assert.throws(() => checkedReport(fixed, 2, 2, false, 'compare_edits'))
  assert.throws(() => checkedReport(fixed, 2, 1, false, 'compare_outputs'))
  for (const key of ['edits', 'reasons', 'spans', 'repeated'])
    assert.throws(() => checkedReport({ ...fixed, [key]: [] }, 2, 2, false, 'compare_outputs'))
})

test('164→168 합성 기록에서 추가 12, 삭제 8, 한국어 20, 일본어 1을 찾아 전수 검사 후에도 보존한다', () => {
  const spans = [
    { current: 0, prior: 0, length: 44 },
    { current: 44, prior: null, length: 12 },
    { current: 56, prior: 44, length: 22 },
    { current: null, prior: 66, length: 8 },
    { current: 78, prior: 74, length: 90 },
  ]
  const edits = Object.freeze(Array(176).fill(0).fill(32, 44, 56).fill(64, 78, 86).fill(4, 96, 116).fill(16, 175))
  const report = { frames: 176, edits, reasons: Array(176).fill(0), spans, repeated: true }
  const quick = checkedReport(report, 168, 164, true, 'compare_edits')
  assert.deepEqual(quick.views, [{ key: 'edits', values: edits }])
  assert.equal(quick.alignment.matched, 156)
  assert.equal(quick.alignment.repeated, true)
  assert.deepEqual(groupChanges(quick.views[0].values, 'all').counts,
    { all: 41, added: 12, removed: 8, ko: 20, en: 0, ja: 1, video: 0, audio: 0 })
  assert.deepEqual(framesAt(quick.alignment.spans, 96), { current: 88, prior: 84 })
  const masks = Object.freeze(edits.map((v, i) => i === 0 || i === 96 ? v | 1 : v))
  const full = checkedReport({ ...report, masks }, 168, 164, true, 'compare_outputs')
  assert.deepEqual(full.views.map((view) => view.key), ['output', 'edits', 'only'])
  assert.deepEqual(full.views[1], quick.views[0])
  const exclude = editRange('44', '55', full.frames)
  for (const [i, counts] of [[0, [42, 30]], [1, [41, 29]], [2, [1, 1]]]) {
    const values = full.views[i].values
    assert.equal(groupChanges(values, 'all').count, counts[0])
    assert.equal(groupChanges(values, 'all', exclude).count, counts[1])
    assert.equal(groupChanges(values, 'added', exclude).count, 0)
    assert.equal(groupChanges(values, 'removed', exclude).count, i === 2 ? 0 : 8)
  }
  assert.deepEqual(groupChanges(full.views[2].values, 'video').ranges, [{ start: 0, end: 0 }])
})

test('편집 사유 8비트의 모든 조합과 별도 자막을 독립적으로 표시한다', () => {
  const labels = ['화면 키프레임', '화면 페이드', '겹침 영상', '새긴 자막', '원음 음량', '교체 음성', '추가 음원', '소리 페이드']
  const reasons = Array.from({ length: 256 }, (_, i) => i)
  const edits = reasons.map((v) => (v % 16 ? 1 : 0) + (v >= 16 ? 2 : 0))
  const report = {
    frames: 256, reasons, edits, repeated: false, spans: [{ current: 0, prior: 0, length: 256 }],
  }
  const quick = checkedReport(report, 256, 256, true, 'compare_edits')
  for (const i of reasons) {
    assert.equal(editReason(quick.edits[i], quick.reasons[i]), labels.filter((_, b) => i & (1 << b)).join(' · '))
  }
  assert.equal(editReason(28, 0), '한국어 자막 · 영어 자막 · 일본어 자막')
  assert.equal(editReason(7, 40), '새긴 자막 · 교체 음성 · 한국어 자막')
  assert.equal(editReason(64, 0), '')
  const full = checkedReport({ ...report, masks: Array(256).fill(0) }, 256, 256, true, 'compare_outputs')
  assert.deepEqual(full.views.map(({ values }) => groupChanges(values, 'all').count), [0, 255, 0])
})

test('출력만은 다른 항목의 편집이라도 그 위치 전체를 빼고 필터와 범위 경계에서 다시 구간을 나눈다', () => {
  const report = {
    frames: 9, spans: [{ current: 0, prior: 0, length: 9 }], repeated: false,
    edits: [0, 0, 1, 2, 3, 0, 0, 0, 5], reasons: [0, 0, 2, 16, 255, 0, 0, 0, 8],
    masks: [3, 1, 2, 1, 0, 3, 0, 1, 7],
  }
  const [output, edits, only] = checkedReport(report, 9, 9, true, 'compare_outputs').views
  assert.deepEqual(only.values, [3, 1, 0, 0, 0, 3, 0, 1, 0])
  const outside = editRange('1', '4', 9)
  assert.deepEqual(groupChanges(only.values, 'all', outside).ranges,
    [{ start: 0, end: 0 }, { start: 5, end: 5 }, { start: 7, end: 7 }])
  assert.deepEqual([output, edits, only].map(({ values }) => groupChanges(values, 'audio').count), [4, 2, 2])
  assert.deepEqual([output, edits, only].map(({ values }) => groupChanges(values, 'ko').count), [1, 1, 0])
  assert.deepEqual(locateChange(groupChanges(only.values, 'audio').ranges, 1), { current: -1, prev: 0, next: 5 })
})

test('같은 편집을 다시 출력한 경우 기록 비교에 없는 화소 차이만 출력만 보기에 남긴다', () => {
  const report = {
    frames: 164, repeated: false, spans: [{ current: 0, prior: 0, length: 164 }],
    edits: Array(164).fill(0), reasons: Array(164).fill(0),
  }
  const quick = checkedReport(report, 164, 164, true, 'compare_edits')
  assert.deepEqual(quick.views.map(({ key }) => key), ['edits'])
  for (const n of [0, 90]) {
    const masks = Array(164).fill(0).fill(1, 0, n)
    const full = checkedReport({ ...report, masks }, 164, 164, true, 'compare_outputs')
    assert.deepEqual(full.views.map(({ values }) => groupChanges(values, 'all').count), [n, 0, n])
    assert.deepEqual(full.views[1], quick.views[0])
  }
})

test('빠른 비교와 전수 검사 모두 잘못된 길이·항목·사유·한쪽 부재를 거부한다', () => {
  const report = {
    frames: 4, repeated: false, edits: [1, 32, 64, 6], reasons: [8, 0, 0, 16],
    spans: [
      { current: 0, prior: 0, length: 1 }, { current: 1, prior: null, length: 1 },
      { current: null, prior: 1, length: 1 }, { current: 2, prior: 2, length: 1 },
    ],
  }
  const masks = [0, 32, 64, 5]
  const quick = (patch) => checkedReport({ ...report, ...patch }, 3, 3, true, 'compare_edits')
  const full = (patch) => checkedReport({ ...report, masks, ...patch }, 3, 3, true, 'compare_outputs')
  assert.equal(quick().views.length, 1)
  assert.equal(full().views.length, 3)
  assert.throws(() => quick({ masks }))
  assert.throws(() => quick({ masks: null }))
  for (const bad of [null, undefined, [0, 32, 64], [0, 32, 32, 5], [1, 0, 64, 5], [0, 32, 64, 1], [4, 32, 64, 5]])
    assert.throws(() => full({ masks: bad }))
  for (const patch of [
    { frames: 3 }, { frames: 4.5 }, { repeated: 0 }, { spans: report.spans.slice(1) },
    { edits: [1, 64, 32, 6] }, { edits: [1, 33, 64, 6] }, { edits: [1, 32, 0, 6] },
    { reasons: [8, 1, 0, 16] }, { reasons: [8, 0, 64, 16] }, { reasons: [8, 0, 0, 0] },
    { edits: [1, 32, 64, 4] }, { reasons: [128, 0, 0, 16] }, { reasons: [17, 0, 0, 16] },
    ...[undefined, null, '1234', [], [1, 32, 64], Array(4), Array(5).fill(0)].flatMap((v) => [{ edits: v }, { reasons: v }]),
    ...[-1, 0, 1.5, NaN, 256, 257, null, '1'].flatMap((v) => [{ edits: [v, 32, 64, 6] }, { reasons: [v, 0, 0, 16] }]),
  ]) {
    assert.throws(() => quick(patch))
    assert.throws(() => full(patch))
  }
})

test('30분 합성 대조에서 12개 삽입과 출력만 30,975개를 구분한다', () => {
  const frames = 43212
  const report = {
    frames, repeated: true, reasons: Array(frames).fill(0),
    spans: [
      { current: 0, prior: 0, length: 21600 }, { current: 21600, prior: null, length: 12 },
      { current: 21612, prior: 21600, length: 21600 },
    ],
    edits: Array(frames).fill(0).fill(32, 21600, 21612),
    masks: Array(frames).fill(0).fill(3, 0, 30987).fill(32, 21600, 21612),
  }
  const { views } = checkedReport(report, frames, 43200, true, 'compare_outputs')
  const [output, edits, only] = views.map(({ values }) => groupChanges(values, 'all'))
  assert.deepEqual([output.count, edits.count, only.count], [30987, 12, 30975])
  assert.deepEqual(edits.ranges, [{ start: 21600, end: 21611 }])
  assert.deepEqual(only.ranges, [{ start: 0, end: 21599 }, { start: 21612, end: 30986 }])
})

test('164→168프레임의 대조 위치 176개와 편집 복귀 번호를 양방향으로 확인한다', () => {
  const spans = [
    { current: 0, prior: 0, length: 36 },
    { current: 36, prior: null, length: 12 },
    { current: 48, prior: 36, length: 64 },
    { current: null, prior: 100, length: 8 },
    { current: 112, prior: 108, length: 56 },
  ]
  const masks = Array(176).fill(0).fill(32, 36, 48).fill(64, 112, 120)
  masks[175] = 31
  const report = { frames: 176, masks, spans, repeated: false }
  assert.deepEqual(checkedAlignment(report, 168, 164), {
    spans, repeated: false, matched: 156, added: 12, removed: 8,
  })
  for (let i = 0; i < 176; i++) {
    const current = i < 112 ? i : i < 120 ? null : i - 8
    const prior = i < 36 ? i : i < 48 ? null : i - 12
    assert.deepEqual(framesAt(spans, i), { current, prior })
    if (current !== null) assert.equal(positionOf(spans, current), i)
  }
  assert.throws(() => framesAt(spans, 176))
  assert.throws(() => positionOf(spans, 168))
  assert.equal(groupChanges(masks, 'all', editRange('112', '175', 176)).count, 12)
  assert.deepEqual(groupChanges(masks, 'ja').ranges, [{ start: 175, end: 175 }])
})

test('서로 붙은 현재만·기준만·내용 변경을 분리하고 양 끝을 포함한 범위 밖에서 다시 센다', () => {
  const masks = [1, 3, 32, 32, 64, 64, 32, 31, 2, 0, 64]
  const { ranges, counts } = groupChanges(masks, 'all')
  assert.deepEqual(counts, { all: 10, video: 3, audio: 3, ko: 1, en: 1, ja: 1, added: 3, removed: 3 })
  assert.deepEqual(ranges, [
    { start: 0, end: 1 }, { start: 2, end: 3 }, { start: 4, end: 5 },
    { start: 6, end: 6 }, { start: 7, end: 8 }, { start: 10, end: 10 },
  ])
  assert.deepEqual(locateChange(ranges, 4), { current: 2, prev: 2, next: 6 })
  const outside = editRange('3', '4', masks.length)
  assert.deepEqual(groupChanges(masks, 'added', outside).ranges, [{ start: 2, end: 2 }, { start: 6, end: 6 }])
  assert.deepEqual(groupChanges(masks, 'removed', outside).ranges, [{ start: 5, end: 5 }, { start: 10, end: 10 }])
})

test('공통 원본이 없는 짧은 현재판과 같은 길이의 반복 원본에서도 첫끝 번호를 보존한다', () => {
  const spans = [{ current: null, prior: 0, length: 2 }, { current: 0, prior: null, length: 1 }]
  const report = { frames: 3, masks: [64, 64, 32], spans, repeated: false }
  assert.equal(checkedAlignment(report, 1, 2).matched, 0)
  const full = checkedReport({ ...report, edits: [64, 64, 32], reasons: [0, 0, 0] }, 1, 2, true, 'compare_outputs')
  assert.deepEqual(full.views.map(({ values }) => groupChanges(values, 'all').count), [3, 3, 0])
  assert.deepEqual(full.views.map(({ values }) => groupChanges(values, 'all').ranges.length), [2, 2, 0])
  assert.equal(positionOf(spans, 0), 2)
  assert.deepEqual(framesAt(spans, 0), { current: null, prior: 0 })
  assert.deepEqual(framesAt(spans, 2), { current: 0, prior: null })
  const repeated = { frames: 2, masks: [0, 1], repeated: true, spans: [
    { current: 0, prior: 0, length: 1 }, { current: 1, prior: 1, length: 1 },
  ] }
  assert.equal(checkedAlignment(repeated, 2, 2).repeated, true)
  assert.throws(() => checkedMasks(repeated, 2))
})

test('대응표의 누락·중복·역순·길이 오류와 한쪽 표시가 섞인 잘못된 마스크를 거부한다', () => {
  const first = { current: 0, prior: 0, length: 1 }
  const gap = { current: null, prior: 1, length: 1 }
  const last = { current: 1, prior: 2, length: 1 }
  const valid = { frames: 3, masks: [0, 64, 31], spans: [first, gap, last], repeated: false }
  assert.equal(checkedAlignment(valid, 2, 3).matched, 2)
  for (const patch of [
    { repeated: undefined }, { repeated: 1 }, { frames: 2 }, { spans: undefined }, { spans: [first, gap] },
    { masks: [0, 64] }, { masks: [0, 32, 31] }, { masks: [0, 65, 31] }, { masks: [0, 0, 31] },
    ...[32, 64, -1, 1.5, null, '1'].map((value) => ({ masks: [value, 64, 31] })),
    ...[null, first, { ...last, current: 2 }, { ...last, prior: 1 }, { ...last, current: undefined },
      { current: null, prior: null, length: 1 }, ...[0, -1, 0.5, 2].map((length) => ({ ...last, length })),
    ].map((span) => ({ spans: [first, gap, span] })),
  ]) assert.throws(() => checkedAlignment({ ...valid, ...patch }, 2, 3))
  assert.throws(() => checkedAlignment(valid, 3, 3))
  assert.throws(() => checkedAlignment(valid, 2, 2))
})

test('없는 쪽은 화면과 자막 모두 null이어야 하고 있는 쪽은 세 언어 문구를 확인한다', () => {
  const image = 'data:image/jpeg;base64,test'
  const cue = { ko: '', en: 'Start', ja: '' }
  for (const position of [{ current: 0, prior: 0 }, { current: 0, prior: null }, { current: null, prior: 0 }]) {
    const pair = {
      current: position.current === null ? null : image, prior: position.prior === null ? null : image,
      captions: { current: position.current === null ? null : cue, prior: position.prior === null ? null : cue },
    }
    assert.equal(checkedPair(pair, position), pair)
    for (const side of ['current', 'prior']) {
      assert.throws(() => checkedPair({ ...pair, [side]: pair[side] ? null : image }, position))
      for (const value of [undefined, pair[side] ? null : cue, { ko: '', en: '' }]) {
        assert.throws(() => checkedPair({ ...pair, captions: { ...pair.captions, [side]: value } }, position))
      }
    }
  }
})
