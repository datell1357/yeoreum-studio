import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  containsFrame,
  corrections,
  cueLength,
  cueProblem,
  cueSelection,
  cutCues,
  moveCue,
  newCue,
  readingTime,
  reviseCues,
  selectedCue,
  suggestCue,
  filmstripRequests,
  thumbnailCounts,
  thumbnailQueue,
} from '../src/production/cues.ts'
import { emptyAssembly, makeClip, spans } from '../src/production/timeline.ts'

const clip = (id, first, frames, captions = ['', '', '']) => ({
  ...makeClip({ id, first, frames }),
  captions,
})
const sample = () => ({
  ...emptyAssembly('9:16'),
  clips: [
    clip('one', 12, 56, ['첫 장면', '', '最初']),
    clip('two', 0, 72, ['  원문 ', 'Second', ' ']),
    clip('three', 0, 48, ['끝', '', '']),
  ],
})
const short = { lang: 'ko', start: 60, end: 80, text: '한 구절만' }

test('컷 자막을 원본 트림과 별개인 출력 시간으로 변환하고 공백만 있는 언어는 건너뛴다', () => {
  const legacy = sample()
  const before = structuredClone(legacy)
  const cues = cutCues(legacy.clips)
  assert.deepEqual(cues, [
    { lang: 'ko', start: 0, end: 44, text: '첫 장면' },
    { lang: 'ja', start: 0, end: 44, text: '最初' },
    { lang: 'ko', start: 44, end: 116, text: '  원문 ' },
    { lang: 'en', start: 44, end: 116, text: 'Second' },
    { lang: 'ko', start: 116, end: 164, text: '끝' },
  ])
  assert.deepEqual(legacy, before)
  assert.equal(legacy.cues, undefined)
  assert.deepEqual(cutCues([]), [])
})

test('3컷과 164프레임을 유지하고 60~79번에만 네 음절 자막을 표시한다', () => {
  const assembly = sample()
  const original = cutCues(assembly.clips)
  assembly.cues = reviseCues(original, 164, 2, short)
  const { entries, frames } = spans(assembly.clips)
  assert.deepEqual(
    entries.map((e) => [e.start, e.end]),
    [
      [0, 44],
      [44, 116],
      [116, 164],
    ]
  )
  assert.equal(frames, 164)
  assert.equal(original[2].end, 116)
  const visible = Array.from({ length: frames }, (_, i) => i).filter((i) =>
    containsFrame(assembly.cues[2], i)
  )
  assert.deepEqual(
    visible,
    Array.from({ length: 20 }, (_, i) => 60 + i)
  )
  assert.deepEqual(readingTime(assembly.cues[2]), { minimum: 24, duration: 20, missingMs: 167 })
  assert.equal(cueProblem(assembly.cues, short, frames, 2), '')
  assert.deepEqual(JSON.parse(JSON.stringify(assembly)), assembly)
})

test('읽기 속도는 문장부호와 공백, 줄바꿈, 한글 분해 표기에 영향받지 않는다', () => {
  for (const text of ['한구절만', '한 구절만!', '한\n구절만', '한 구절만'.normalize('NFD')]) {
    assert.equal(readingTime({ ...short, text }).missingMs, 167)
  }
  assert.equal(readingTime({ ...short, end: 83 }).missingMs, 42)
  assert.equal(readingTime({ ...short, end: 84 }).missingMs, 0)
  assert.equal(readingTime({ ...short, lang: 'en', text: 'abcdefghijklmno' }).minimum, 24)
  assert.equal(readingTime({ ...short, lang: 'ja', text: 'おはよう' }).minimum, 24)
})

test('교정 미리보기 취소는 수정 중인 값으로, 편집 취소는 저장된 자막으로 돌아간다', () => {
  const cues = [{ ...short, text: '기존 문구' }]
  const inspector = cueSelection(cues)
  const tracks = cueSelection(cues)
  let updates = 0
  const release = tracks.subscribe(() => updates++)
  inspector.edit(0, short)
  const proposals = [
    { ...short, end: 84 },
    { ...short, text: '한\n구절만' },
    { ...short, text: '한 구절' },
  ]
  for (const [n, action] of corrections.entries()) {
    const proposed = suggestCue(short, action)
    assert.deepEqual(proposed, proposals[n])
    inspector.preview(0, action, proposed)
    assert.deepEqual(tracks.current().preview.cue, proposed)
    assert.equal(cues[0].text, '기존 문구')
    inspector.cancel()
    assert.equal(tracks.current().draft, short)
    assert.equal(tracks.current().preview, undefined)
    assert.deepEqual(reviseCues(cues, 164, 0, proposed), [proposed])
  }
  inspector.cancel()
  release()
  assert.equal(updates, 8)
  assert.deepEqual(tracks.current(), { index: 0 })
  assert.equal(cueSelection(structuredClone(cues)).current().index, -1)
  assert.equal(suggestCue(proposals[0], '늘리기'), null)
  assert.equal(suggestCue(proposals[1], '줄 나누기'), null)
})

test('늘리기와 이동이 다음 자막이나 영상 끝에 닿으면 허용하고 넘으면 거절한다', () => {
  const next = { ...short, start: 84, end: 112 }
  const extended = suggestCue(short, '늘리기')
  assert.deepEqual(reviseCues([next, short], 164, 1, extended), [next, extended])
  const crowded = [{ ...next, start: 83 }, short]
  const before = structuredClone(crowded)
  assert.throws(() => reviseCues(crowded, 164, 1, extended), /겹칩니다/)
  assert.throws(() => reviseCues(crowded, 164, 1, moveCue(short, 64)), /겹칩니다/)
  assert.deepEqual(crowded, before)
  assert.equal(cueProblem([], extended, 84), '')
  assert.match(cueProblem([], extended, 83), /범위/)
})

test('언어 간 겹침, 언어 변경, 경계에 붙은 자막과 양방향 충돌을 구분한다', () => {
  const english = { ...short, lang: 'en', text: 'Same time' }
  const japanese = { ...short, lang: 'ja', text: '同じ時刻' }
  const list = reviseCues(reviseCues([short], 164, -1, english), 164, -1, japanese)
  assert.equal(list.length, 3)
  assert.throws(() => reviseCues(list, 164, 1, { ...english, lang: 'ko' }), /겹칩니다/)
  for (const start of [40, 80]) assert.equal(cueProblem(list, moveCue(short, start), 164), '')
  for (const [start, end] of [
    [41, 61],
    [79, 99],
    [60, 80],
    [62, 65],
    [59, 81],
  ]) {
    assert.match(cueProblem(list, { ...short, start, end }, 164), /겹칩니다/)
  }
  assert.equal(cueProblem(list, short, 164, 0), '')
})

test('두 줄 합계 160자, 유니코드 문자, 빈 줄과 SRT 삽입을 저장 검사와 같이 판정한다', () => {
  const text = '가'.repeat(80) + '\n' + '𠮷'.repeat(79)
  assert.equal(cueLength(text), 160)
  assert.equal(cueProblem([], { ...short, text }, 164), '')
  for (const invalid of [
    '',
    '   ',
    '첫\n둘\n셋',
    '글\n',
    ' \n글',
    text + '자',
    '시각 --> 끝',
    '택\t일',
    '원\r문',
    '제어\u0000',
  ]) {
    assert.throws(() => reviseCues([], 164, -1, { ...short, text: invalid }))
  }
})

test('역순, 빈 구간, 소수, 범위 밖, 지원하지 않는 언어와 초과 개수를 차단한다', () => {
  for (const [start, end] of [
    [-1, 21],
    [80, 80],
    [79, 61],
    [1.5, 25],
    [60, 165],
    [NaN, 2],
    [0, Infinity],
  ]) {
    assert.throws(() => reviseCues([], 164, -1, { ...short, start, end }))
  }
  assert.equal(cueProblem([], { ...short, start: 0, end: 1 }, 1), '')
  assert.match(cueProblem([], { ...short, lang: 'fr' }, 164), /언어/)
  assert.throws(() => reviseCues([], 164, 0, null), /다시 선택/)
  const max = Array.from({ length: 4096 }, (_, i) => ({ ...short, start: i, end: i + 1 }))
  assert.match(cueProblem(max, moveCue(short, 4096), 5000), /4,096/)
  assert.equal(cueProblem(max, moveCue(short, 4096), 5000, 4095), '')
})

test('자막 한 개가 컷 경계를 넘어 이동해도 선택과 길이를 보존하고 마지막 삭제는 빈 배열이다', () => {
  const a = sample()
  const at = moveCue(short, 34)
  assert.deepEqual([at.start, at.end], [34, 54])
  const cues = reviseCues([], 164, -1, at)
  assert.equal(cueSelection(cues).current().index, 0)
  assert.equal(cueProblem(cues, at, 53, 0).includes('범위'), true)
  assert.equal(cues[0].end, 54)
  a.cues = reviseCues(cues, 164, 0, null)
  assert.deepEqual(a.cues, [])
  assert.equal(a.clips[0].captions[0], '첫 장면')
  assert.equal(cueSelection(a.cues).current().index, -1)
})

test('재생 위치를 따라가다가 명시적으로 선택하면 다른 프레임에서도 같은 자막을 유지한다', () => {
  const list = [short, moveCue(short, 80)]
  assert.equal(selectedCue(list, 80, -1), 1)
  assert.equal(selectedCue(list, 80, 0), 0)
  const ui = cueSelection(list)
  ui.begin(1, newCue(list, 'ko', 50, 164))
  assert.deepEqual(ui.current().draft, { lang: 'ko', start: 50, end: 60, text: '' })
  ui.cancel()
  assert.deepEqual(ui.current(), { index: 1 })
  assert.equal(newCue(list, 'en', 50, 164).end, 74)
  assert.equal(newCue(list, 'ja', 163, 164).end, 164)
})

test('22컷과 300컷을 분할하지 않고 컷 중간에 자막을 한 개씩 삽입한다', () => {
  for (const count of [22, 300]) {
    const clips = Array.from({ length: count }, (_, i) => clip(String(i), 0, 144))
    const { entries, frames } = spans(clips)
    let cues = []
    for (const { start } of entries) cues = reviseCues(cues, frames, -1, moveCue(short, start + 60))
    assert.equal(frames, count === 300 ? 43200 : 3168)
    assert.equal(clips.length, count)
    assert.equal(cues.length, count)
    assert.ok(cues.every((c, i) => c.start === entries[i].start + 60 && c.end === entries[i].start + 80))
  }
})

test('300컷의 전체 및 확대 구간에서 보이는 썸네일만 최대 16장 요청한다', () => {
  const { entries } = spans(Array.from({ length: 300 }, (_, i) => clip(String(i), 0, 144)))
  for (const [from, to] of [
    [0, 43200],
    [0, 10800],
    [1440, 1750],
    [43199, 43200],
  ]) {
    const counts = thumbnailCounts(entries, from, to)
    const total = [...counts.values()].reduce((a, b) => a + b, 0)
    assert.ok(total > 0 && total <= 16)
    for (const [i, n] of counts) {
      assert.ok(n <= 9)
      assert.ok(entries[i].start < to && entries[i].end > from)
    }
  }
  assert.deepEqual([...thumbnailCounts(entries, 144, 288).keys()], [1])
  assert.equal(thumbnailCounts(entries, 155, 155).size, 0)
  assert.equal(thumbnailCounts([], 0, 0).size, 0)
})

test('썸네일은 둘씩 처리하고 화면 밖으로 나간 대기 요청은 건너뛴다', async () => {
  const enqueue = thumbnailQueue()
  const started = []
  const release = []
  const cancel = Array.from({ length: 5 }, (_, i) =>
    enqueue(
      () =>
        new Promise((resolve) => {
          started.push(i)
          release[i] = resolve
        })
    )
  )
  assert.deepEqual(started, [0, 1])
  cancel[2]()
  release[1]()
  await Promise.resolve()
  assert.deepEqual(started, [0, 1, 3])
  release[0]()
  await Promise.resolve()
  assert.deepEqual(started, [0, 1, 3, 4])
  release[3]()
  release[4]()
})

test('같은 썸네일의 진행 중 작업만 공유하고 화면 이탈 및 재진입을 구분한다', async () => {
  const seen = []
  const jobs = []
  const ask = filmstripRequests((id, index) => new Promise((resolve) => jobs.push({ id, index, resolve })))
  const cancel = ask('a', 7, () => seen.push('취소'))
  ask('a', 7, (value) => seen.push(value))
  cancel()
  assert.equal(jobs.length, 1)
  jobs[0].resolve('첫 화면')
  await Promise.resolve()
  assert.deepEqual(seen, ['첫 화면'])
  const leave = ask('a', 7, () => seen.push('늦은 화면'))
  leave()
  ask('a', 7, (value) => seen.push(value))
  jobs[1].resolve('이전 요청 완료')
  await new Promise((resolve) => setImmediate(resolve))
  assert.equal(jobs.length, 3)
  jobs[2].resolve('다시 확인')
  await Promise.resolve()
  assert.deepEqual(seen, ['첫 화면', '다시 확인'])
})

test('같은 프레임 번호의 다른 원본과 실패 후 재시도는 독립적으로 처리한다', async () => {
  const calls = []
  const ask = filmstripRequests(async (id, index) => {
    calls.push([id, index])
    if (calls.length === 1) throw Error('연결 확인')
    return id
  })
  const read = (id) => new Promise((resolve) => ask(id, 0, (value, error) => resolve(value || error)))
  const [first, second] = await Promise.all([read('a'), read('b')])
  assert.match(first, /연결 확인/)
  assert.equal(second, 'b')
  assert.equal(await read('a'), 'a')
  assert.deepEqual(calls, [['a', 0], ['b', 0], ['a', 0]])
})
