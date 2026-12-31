import { test } from 'node:test'
import assert from 'node:assert/strict'
import { dispatcher } from '../src/agent-dispatch.ts'
import { editingOrder, editTools, isOrder } from '../src/production/editing-orders.ts'
import {
  anchoredFrame,
  assemble,
  checkPatch,
  draftOnly,
  emptyAssembly,
  makeClip,
  point,
  readingOf,
  spans,
  trimRange,
} from '../src/production/timeline.ts'

const source = (id, scene, frames, first = 0) => ({
  id,
  scene,
  frames,
  first,
  model: first ? 'Kling 4.5' : '로컬',
  label: scene,
  code: id,
  version: 1,
  speech: { script: '오늘은 날씨가 좋습니다.', reading: '오늘은 날씨가 조씀니다.' },
})
const list = [source('a', 'one', 60, 12), source('b', 'two', 72), source('c', 'three', 60)]
const assembly = () => ({ ...emptyAssembly('9:16'), clips: assemble(list) })
const segment = (start = 20, end = 68) => ({
  start,
  end,
  word: '좋습니다.',
  reading: '조씀니다.',
  sound: null,
})
const session = (timeline = assembly()) => ({
  ready: true,
  phase: 6,
  flags: { current: { busy: false } },
  shot: { aspect: '9:16' },
  rev: 5,
  latest: { current: { current: 'one', timeline } },
  delivery: {},
  query: async (task) => {
    assert.deepEqual(
      [task.op, task.request.kind],
      task.op === 'timeline' ? ['timeline', 'catalog'] : ['schedule', 'list']
    )
    return task.op === 'timeline' ? { list } : { events: [], stamp: 'empty' }
  },
})

test('씬별 첫 유효 확정본 한 개와 참조 앞컷 한 번만 반영', () => {
  const broken = source('short', 'one', 12, 12)
  assert.throws(() => makeClip(broken), /12프레임/)
  const items = [broken, list[0], source('old', 'one', 92), ...list.slice(1)]
  const a = assemble(items)
  assert.deepEqual(
    a.map((r) => [r.take, r.start, r.end]),
    [
      ['a', 12, 60],
      ['b', 0, 72],
      ['c', 0, 60],
    ]
  )
  assert.deepEqual(assemble(items), a)
  a[0].captions[0] = '수정'
  assert.notEqual(assemble(items)[0].captions[0], '수정')
  assert.equal(makeClip({ ...list[0], speech: { script: '말'.repeat(161) } }).captions[0], '')
})

test('좌표 양끝과 모든 원본 위치를 포함·제외 경계에 맞춘다', () => {
  const { frames, entries } = spans(assembly().clips)
  assert.equal(frames, 180)
  const expected = list.flatMap((s) =>
    Array.from({ length: s.frames - s.first }, (_, i) => [s.id, i + s.first])
  )
  for (let n = -1; n <= frames; n++) {
    const hit = point(entries, n)
    assert.deepEqual([hit.clip.take, hit.source], expected[Math.max(0, Math.min(n, frames - 1))])
  }
  assert.equal(point([], 0), undefined)
  const single = list.map((s) => ({ ...makeClip(s), end: s.first + 1 }))
  assert.deepEqual(
    spans(single).entries.map((q) => q.end),
    [1, 2, 3]
  )
})

test('첫 컷과 가운데 컷 트림 뒤 커서가 같은 원본 프레임이나 가장 가까운 끝에 남는다', () => {
  const { clips } = assembly()
  const old = spans(clips).entries
  for (const i of [0, 1]) {
    const next = structuredClone(clips)
    next[i].start += 9
    next[i].end -= 12
    const entries = spans(next).entries
    for (let f = old[i].start; f < old[i].end; f++) {
      const hit = point(old, f)
      const current = point(entries, anchoredFrame(hit, entries))
      assert.equal(current.index, i)
      assert.equal(current.source, Math.max(next[i].start, Math.min(next[i].end - 1, hit.source)))
    }
  }
  assert.equal(anchoredFrame(undefined, []), 0)
  assert.equal(anchoredFrame(point(old, 3), []), 0)
})

test('녹음과 합성의 입력 경계, 인접 교체, 중복과 주입 거부', () => {
  const clip = makeClip(list[1])
  clip.patches = [segment()]
  assert.deepEqual(trimRange(clip, list[1]), { min: 0, max: 72, latestStart: 20, earliestEnd: 68 })
  assert.equal(checkPatch(clip, segment(0, 20)), '')
  assert.equal(checkPatch(clip, segment(68, 72)), '')
  assert.equal(checkPatch(clip, { ...segment(0, 1), reading: '', sound: { rel: '발음.wav', hash: 'x' } }), '')
  for (const p of [
    segment(0, 21),
    segment(21, 25),
    segment(67, 72),
    segment(-1, 5),
    segment(0, 0),
    segment(68, 73),
    segment(1.2, 3),
  ])
    assert.ok(checkPatch(clip, p))
  for (const reading of ['', '   ', '[[slnc 4]]', '--입력', '??', '말\n바꿈'])
    assert.ok(checkPatch(clip, { ...segment(1, 2), reading }))
  assert.ok(checkPatch(clip, { ...segment(2, 3), word: '없는 말' }))
  clip.patches = Array.from({ length: 16 }, (_, i) => segment(i, i + 1))
  assert.ok(checkPatch(clip, segment(20, 23)))
  assert.equal(readingOf('같이 국물 학교 좋습니다.'.normalize('NFD')), '가치 궁물 학꾜 조씀니다.')
})

test('합의한 조립 제한, 시간표와 발음 변경은 미리보기만 생성한다', async () => {
  assert.equal(editTools.length, 8)
  const project = session()
  const current = structuredClone(project.latest.current)
  const first = await editingOrder('/트림 1 13 50', project)
  assert.equal(first.next.clips[0].start, 13)
  assert.equal(first.tool, 'timeline_trim')
  const patch = await editingOrder('/발음교체 2 20 68 좋습니다. | 조씀니다.', project)
  assert.deepEqual(patch.next.clips[1].patches, [segment()])
  assert.deepEqual(project.latest.current, current)
  assert.notEqual(patch.scope, first.scope)
  project.rev++
  assert.notEqual((await editingOrder('/트림 1 13 50', project)).scope, first.scope)
  project.latest.current.timeline = patch.next
  await assert.rejects(editingOrder('/트림 2 0 67', project), /음성/)
  await assert.rejects(editingOrder('/발음교체 2 67 71 좋습니다. | 조씀니다.', project), /겹칩니다/)
  for (const [command, product] of [
    ['/최종영상', 'final'],
    ['/외부편집', 'exchange'],
    ['/가편집', 'preview'],
    ['/소명자료', 'evidence'],
  ]) {
    assert.equal((await editingOrder(command, project)).product, product)
  }
  await assert.rejects(editingOrder('/전사대조', project), /최종/)
  project.delivery.final = { hash: '원본' }
  assert.equal((await editingOrder('/전사대조', project)).product, 'verify')
  for (const command of [
    '/트림 1 11 56',
    '/트림 0 0 10',
    '/트림 1 55 55',
    '/트림 2 0 73',
    '/트림 1 12 56 원본|변경',
    '/최종영상 추가',
    '/가편집\n',
    '/발음교체 1 12 24 없는말|안녕',
  ])
    await assert.rejects(editingOrder(command, project))
})

test('생성 모델 표기가 달라도 조립 직후 480p 유지', async () => {
  for (const name of ['Seedance 2.5', 'SEE_DANCE', '시드 댄스', '씨댄스', '시댄스'.normalize('NFD')]) {
    assert.ok(draftOnly(name))
    const s = session({ ...assembly(), size: 1080 })
    s.query = async () => ({ list: [{ ...list[1], model: name }] })
    const plan = await editingOrder('/씬조립', s)
    assert.equal(plan.next.size, 480)
    assert.equal(s.latest.current.timeline.size, 1080)
  }
  assert.ok(!draftOnly('Kling 4.5'))
})

test('채팅에서 현지 시각과 중복 일정을 확인하고 외부 게시 요청은 거부한다', async () => {
  const s = session()
  const text = '/일정 2032-02-29 16:30 작품 채널 | 예고편'
  const { event } = await editingOrder(text, s)
  assert.equal(event.event.date, new Date(2032, 1, 29, 16, 30).getTime())
  assert.equal(event.event.status, 'scheduled')
  assert.equal(event.event.channel, '작품 채널')
  s.query = async () => ({ events: [event.event], stamp: 'changed' })
  await assert.rejects(editingOrder(text, s), /이미/)
  for (const line of [
    text.replace('2032', '2031'),
    text.replace('16:30', '24:30'),
    text.replace('16:30', '16:60'),
    text.replace('작품 채널', ''),
    text + '|추가',
    '/업로드',
    '/게시',
  ])
    await assert.rejects(editingOrder(line, s))
  assert.equal(isOrder('/일정삭제'), false)
})

test('편집 도구가 실행 권한을 얻기 전에 변경이나 출력을 할 수 없다', async () => {
  const s = session()
  const proposals = []
  const dispatch = dispatcher(
    () => assert.fail('직접 실행'),
    {},
    { id: 'test' },
    (p) => proposals.push(p),
    () => s
  )
  const args = { text: '/트림 1 12 50' }
  const result = await dispatch({ tool: 'timeline_trim', args })
  assert.equal(result.saved, false)
  assert.equal(proposals[0].tool, 'timeline_edit')
  assert.equal(proposals[0].scope, (await editingOrder(args.text, s)).scope)
  await assert.rejects(dispatch({ tool: 'timeline_assemble', args }), /다릅니다/)
  s.flags.current.busy = true
  await assert.rejects(dispatch({ tool: 'timeline_trim', args }))
  s.flags.current.busy = false
  s.phase = 5
  await assert.rejects(dispatch({ tool: 'timeline_trim', args }))
  assert.equal(proposals.length, 1)
  assert.equal(s.latest.current.timeline.clips[0].end, 60)
})
