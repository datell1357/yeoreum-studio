import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  actor, addScene, describe, following, listScenes, rawKey, rawOf, startProduction, total,
} from '../src/production/production.ts'
import { checkBoard, makeBoard } from '../src/production/board.ts'
import { editProblem, emptyAssembly, makeClip, spans } from '../src/production/timeline.ts'
import { planOrders } from '../src/production/direction-orders.ts'

function fixture() {
  const p = startProduction()
  for (const block of [false, true, false]) addScene(p, block, false)
  for (const { shot } of listScenes(p)) shot.fields = describe(shot, '드라마')
  const clip = makeClip({ id: crypto.randomUUID(), first: 12, frames: 60 })
  p.timeline = { ...emptyAssembly('16:9'), clips: [clip, structuredClone(clip), structuredClone(clip)] }
  return p
}
const shots = (p) => listScenes(p).map(({ shot }) => shot)
const primary = (p) => shots(p).map((s) => s.cuts[0])
const lenses = (p) => primary(p).map((c) => c.camera.lens)
const lengths = (p) => primary(p).map((c) => c.frames)
const volumes = (p) => p.timeline.clips.map((c) => c.volume)
const plan = (order, body = fixture()) => planOrders(order, body, '드라마')

test('화면 예문과 안내 6개에서 대상·값을 확인한다', () => {
  const p = plan('1~3번 씬의 각 컷은 렌즈를 50mm로 바꾸고 길이는 3초로 맞춰 줘.').next
  assert.deepEqual(lenses(p), [50, 50, 50, 32])
  assert.deepEqual(lengths(p), [72, 72, 72, 48])
  const [c] = primary(plan('첫 장면의 첫 컷은 카메라를 고정하고 1번 배우가 뛰게 해 줘.').next)
  assert.equal(c.camera.move, 'fixed')
  assert.deepEqual(c.camera.from, c.camera.to)
  assert.deepEqual(c.camera.target, c.camera.aim)
  assert.equal(c.actors[0].pose, 'run')
  const mixed = plan('1~3번 씬은 35mm로 하고 타임라인 마지막 컷은 원음을 꺼 줘.').next
  assert.deepEqual(lenses(mixed), [35, 35, 35, 32])
  assert.deepEqual(volumes(mixed), [100, 100, 0])
  assert.deepEqual(volumes(plan('타임라인 1~2번 컷은 음소거').next), [0, 0, 100])
  assert.deepEqual(volumes(plan('마지막 컷 원음을 60%로').next), [100, 100, 60])
  const empty = fixture()
  primary(empty)[0].actors = []
  const light = plan('첫 장면의 첫 컷은 카메라를 고정하고 조명 강도를 3으로 맞춰 줘.', empty)
  assert.equal(primary(light.next)[0].light.intensity, 3)
})

const variants = [
  ['첫 번째 장면과 세 번째 장면의 렌즈를 50밀리로 바꾸고 두 번째 장면은 배우가 뛰게 해줘.',
    (p) => [lenses(p), primary(p)[1].actors[0].pose], [[50, 32, 50, 32], 'run']],
  ['1번 씬부터 3번 씬까지 길이를 2.5초로 늘려 주세요.', lengths, [60, 60, 60, 48]],
  ['씬 1, 3은 35mm로, 씬 2는 85mm로 맞춰 줘.', lenses, [35, 85, 35, 32]],
  ['1번과 3번 씬의 배우 1을 앉히고 마지막 컷 원음을 40%로 해줘',
    (p) => [primary(p).map((c) => c.actors[0].pose), volumes(p)], [['sit', 'walk', 'sit', 'walk'], [100, 100, 40]]],
  ['B01-S02는 12프레임 줄이고 B02-S01은 1초 늘려줘', lengths, [48, 36, 72, 48]],
  ['현재 씬은 렌즈를 85mm로 해 주고 첫 씬은 24mm로.', lenses, [24, 32, 32, 85]],
  ['편집판의 첫 컷과 마지막 컷을 무음 처리해 주세요.', volumes, [0, 100, 0]],
  ['타임라인에서 1번과 3번 컷은 원음 볼륨을 75퍼센트로 조정해 줘.', volumes, [75, 100, 75]],
  ['씬 1부터 3까지 0.5초씩 더 짧게 해 줘', lengths, [36, 36, 36, 48]],
  ['모든 장면의 구도를 클로즈업으로 하고\n둘째 장면은 손을 내밀게 해 줘',
    (p) => [primary(p).every((c) => c.composition === '클로즈업'), primary(p)[1].actors[0].pose], [true, 'reach']],
  ['1번부터 3번까지의 씬은 50MM 렌즈로 통일해 줘'.normalize('NFD'), lenses, [50, 50, 50, 32]],
  ['마지막 장면은 카메라를 후진하고 조명 강도는 2.75로 바꿔 주세요. 그리고 2번 컷은 음소거해줘.',
    (p) => [primary(p)[3].camera.move, primary(p)[3].light.intensity, volumes(p)], ['dolly', 2.75, [100, 0, 100]]],
]
test('별도 작성한 한국어 표현 ' + variants.length + '개의 실제 촬영·편집 값을 대조한다', () => {
  for (const [text, read, expected] of variants) assert.deepEqual(read(plan(text).next), expected, text)
})

// 세 씬, 세 컷. 입력 문장을 바꾸지 않고 각 속성의 대상과 나머지 기본값까지 비교한다.
const conversation = [
  ['1번부터 3번 씬까지 렌즈를 50mm로 바꾸고, 길이는 3초로 맞추고, 배우는 뛰게 해줘. 그리고 타임라인 2번 컷은 음소거해줘.',
    { lens: [50, 50, 50], frames: [72, 72, 72], pose: ['run', 'run', 'run'], volume: [100, 0, 100] }],
  ['1번 씬부터 3번 씬까지 렌즈는 50mm, 길이는 4초로 맞추고 배우는 달리기로 바꿔줘. 타임라인 1·2번 컷은 원음 꺼줘',
    { lens: [50, 50, 50], frames: [96, 96, 96], pose: ['run', 'run', 'run'], volume: [0, 0, 100] }],
  ['1번, 3번 씬은 렌즈 50mm로 바꾸고 2번 씬은 배우가 달리게 해 줘',
    { lens: [50, 32, 50], pose: ['walk', 'run', 'walk'] }],
  ['1번부터 3번까지 씬은 3초, 35mm로 찍어 줘.', { frames: [72, 72, 72], lens: [35, 35, 35] }],
  ['첫 장면은 3초로 하고 두 번째 장면은 배우가 달리게, 세 번째 장면은 카메라를 고정해 줘. 편집판에서 첫 컷과 마지막 컷은 음소거해 줘.',
    { frames: [72, 48, 48], pose: ['walk', 'run', 'walk'], rail: ['initial', 'initial', 'fixed'], volume: [0, 100, 0] }],
  ['1번과 3번 장면은 카메라를 앞으로 밀고 길이는 4초로 맞춰 줘.',
    { rail: ['in', 'initial', 'in'], frames: [96, 48, 96] }],
  ['첫 번째랑 두 번째 씬은 3초로 바꾸고 세 번째 씬은 85mm로 해줘', { frames: [72, 72, 48], lens: [32, 32, 85] }],
  ['1~3번 씬을 각각 3초로 늘리고 카메라는 50mm 렌즈로 맞춰줘', { frames: [72, 72, 72], lens: [50, 50, 50] }],
  ['씬 1~3은 렌즈 50mm에 길이 3초로 하고, 배우 1은 뛰게 해줘',
    { lens: [50, 50, 50], frames: [72, 72, 72], pose: ['run', 'run', 'run'] }],
  ['1번 씬은 50mm 렌즈, 2번 씬은 35mm. 타임라인 1번에서 3번 컷까지 음소거해줘',
    { lens: [50, 35, 32], volume: [0, 0, 0] }],
  ['두 번째 씬은 4초로 바꾸고 카메라는 고정, 배우를 걷게 해 주세요. 마지막 컷 원음 꺼 줘.',
    { frames: [48, 96, 48], rail: ['initial', 'fixed', 'initial'], volume: [100, 100, 0] }],
  ['1~3번 씬은 전부 3초로 맞추고 카메라 고정, 배우 한 명은 뛰게 해줘',
    { frames: [72, 72, 72], rail: ['fixed', 'fixed', 'fixed'], pose: ['run', 'run', 'run'] }],
  ['1,2번 씬은 85mm, 3번 씬은 전신 샷으로 바꿔주고, 편집본의 2번째 컷을 음소거해줘',
    { lens: [85, 85, 32], composition: ['미디엄 와이드', '미디엄 와이드', '전신샷'], volume: [100, 0, 100] }],
  ['1번 장면은 렌즈 35mm, 2번은 50mm, 3번은 85mm로 바꿔 줘.', { lens: [35, 50, 85] }],
  ['타임라인 첫 번째 컷이랑 두 번째 컷을 음소거한 다음 세 번째 컷은 볼륨 30%로 맞춰 줘', { volume: [0, 0, 30] }],
  ['첫 씬 길이를 3초로, 마지막 씬은 1초 더 길게. 타임라인 1, 3번 컷의 소리를 꺼 줘',
    { frames: [72, 48, 72], volume: [0, 100, 0] }],
  ['1번 씬의 조명을 3으로, 2번 씬의 조명은 2로 해 줘', { light: [3, 2, 2.4] }],
  ['첫 씬은 클로즈업으로 찍고, 마지막 장면은 카메라를 뒤로 빼 줘',
    { composition: ['클로즈업', '미디엄 와이드', '미디엄 와이드'], rail: ['initial', 'initial', 'out'] }],
  ['1번~3번 씬까지 카메라 렌즈를 50mm로 바꿔줘. 각 씬은 4초로 해줘.',
    { lens: [50, 50, 50], frames: [96, 96, 96] }],
  ['첫 씬 카메라는 고정하고 두 번째 씬은 달리 인으로, 세 번째 씬은 줌인해 줘.', null],
  ['1번과 2번 씬의 길이를 4초로 늘리고, 조명 밝기는 3.5로 바꾸고, 배우는 의자에 앉혀줘', null],
  ['1번 씬과 2번 씬은 카메라 렌즈 50mm로, 길이는 3초로, 동작은 달리기로 바꿔주세요',
    { lens: [50, 50, 32], frames: [72, 72, 48], pose: ['run', 'run', 'walk'] }],
  ['1번 장면부터 3번 장면까지 각 4초로, 카메라는 50mm로 해 줘',
    { frames: [96, 96, 96], lens: [50, 50, 50] }],
  ['앞의 두 씬은 3초로 해 주고 마지막 컷 소리는 꺼 줘', { frames: [72, 72, 48], volume: [100, 100, 0] }],
  ['첫 두 장면은 렌즈를 50밀리로 설정하고 마지막 컷은 음소거해줘',
    { lens: [50, 50, 32], volume: [100, 100, 0] }],
  ['1씬은 3초로 늘려 주고, 2씬은 50mm 렌즈로, 3씬 배우를 뛰게 해줘.',
    { frames: [72, 48, 48], lens: [32, 50, 32], pose: ['walk', 'walk', 'run'] }],
  ['첫 장면이랑 마지막 장면은 3초로 늘리고 타임라인 2번 컷의 원음은 꺼 줘.',
    { frames: [72, 48, 72], volume: [100, 0, 100] }],
  ['1번과 2번 씬은 카메라를 고정하고, 3번 씬은 구도를 와이드로 바꿔 줘. 타임라인 첫 컷만 음소거해 줘.',
    { rail: ['fixed', 'fixed', 'initial'], composition: ['미디엄 와이드', '미디엄 와이드', '와이드'], volume: [0, 100, 100] }],
  ['첫 장면에선 카메라를 고정하고, 마지막 장면에선 배우가 뛰도록 해 줘.',
    { rail: ['fixed', 'initial', 'initial'], pose: ['walk', 'walk', 'run'] }],
  ['1~3번 장면은 50mm로 바꾸고 2번 컷과 3번 컷은 소리를 꺼 주세요.',
    { lens: [50, 50, 50], volume: [100, 0, 0] }],
]
test('대화체 30개 중 지원 28개와 미지원 2개를 구분한다', () => {
  const p = fixture()
  p.blocks[1].scenes.pop()
  p.current = shots(p)[2].id
  const read = (v) => ({
    lens: lenses(v), frames: lengths(v), volume: volumes(v),
    light: primary(v).map((c) => c.light.intensity),
    composition: primary(v).map((c) => c.composition),
    pose: primary(v).map((c) => c.actors[0].pose),
    rail: primary(v).map(({ camera: c }) => c.move === 'fixed' ? 'fixed' :
      c.to[2] === 3.4 ? 'initial' : c.to[2] < c.from[2] ? 'in' : 'out'),
  })
  const before = read(p)
  for (const [text, expected] of conversation) {
    if (!expected) assert.throws(() => plan(text, p), Error, text)
    else assert.deepEqual(read(plan(text, p).next), { ...before, ...expected }, text)
    assert.deepEqual(read(p), before)
  }
})

const invalid = [
  '1번 씬 50mm, 2번은 뛰게 해 줘', '1번 씬의 첫 컷 50mm, 2번은 35mm',
  '', '씬을 수정해 줘', '2번은 50mm', '중간 씬을 50mm', '가장 긴 컷은 음소거',
  '1번 씬 제외하고 모든 씬 3초', '1번 씬 3초로 하지 마', '1번 씬은 50mm로 바꾸지마',
  '1번 씬을 3초로 하고 2번 씬은 바꾸지 말고 3번 씬도 3초', '1번 씬 렌즈 50mm, 나머지는 그대로',
  '1번 씬은 3초, 2번 씬은 밝을 때만 85mm', '1번 씬 50mm 또는 85mm', '모든 씬이 어두우면 24mm로',
  '1번 컷 원음을 끄지 마', '1번 컷은 음소거 하지 말아줘', '2번 컷은 음소거 안 해 줘',
  '1번 씬은 50mm로 바꾸고 결제해줘', '1번 씬 50mm, /출력', '1번 씬 3초로 하고 저장해 줘',
  '1번 씬 50mm. 새로 생성', '1번 컷은 음소거하고 잠금 해제', '1번 씬 3초로 하고',
  '1번 씬 3초.\n알 수 없는 말', '첫 씬 50mm\u0000', '1번 씬 3초\u200b', '1번 씬 3초' + ' '.repeat(1000),
  '0번 씬 3초', '5번 씬 3초', '4~2번 씬 3초', '1~5번 씬은 50mm', '1번 씬부터 3번 씬 3초',
  '1번 씬과 1번 씬 3초', '1번 씬 3초, 1~2번 씬 4초', 'B03-S01 카메라 고정',
  '1번 씬 2번 컷을 3초로', '1번 씬 렌즈 7mm', '1번 씬 렌즈 301mm', '1번 씬 렌즈 35.5초',
  '1번 씬 길이 0초', '첫 장면 60.5초', '1번 씬 0.1초', '1번 씬 2초 줄여줘', '1번 씬 1초로 늘려',
  '1번 씬 1.5프레임', '1번 씬은 -1초', '1번 씬 2번 배우를 뛰게', '1번 씬 조명 12.1',
  '1번 씬 50mm, 1번 컷 원음 151%', '1번 컷 50%', '4번 컷은 음소거', '현재 컷은 음소거',
  '1번 컷은 3초로', '1번 씬 음소거', '1번 씬과 2번 컷 50mm', '1번 컷 음소거, 1번 컷 원음 15%',
  '1번 씬은 32mm로, 마지막 컷 원음 100%로',
]
test('무효·미해석·부정·경계·빈 변경 ' + invalid.length + '건은 원본에 영향 없이 전부 거부한다', () => {
  const p = fixture()
  const before = structuredClone(p)
  for (const text of invalid) {
    assert.throws(() => plan(text, p), Error, text)
    assert.deepEqual(p, before)
  }
})

test('다중 촬영 컷과 여러 배우는 대상을 구별하며 24fps 및 10분 한계를 지킨다', () => {
  const p = fixture()
  const [first] = shots(p)
  first.cuts.push(following(first.cuts[0]))
  first.cuts[1].actors.push(actor(1))
  assert.throws(() => plan('1~2번 씬 길이는 3초', p), /여러 개/)
  assert.throws(() => plan('모든 씬의 배우가 뛰게 해줘', p), /배우 번호/)
  const result = plan('1번 씬의 마지막 컷은 2번 배우를 앉히고, 1번 씬은 각 컷을 72프레임으로', p)
  const [a, b] = shots(result.next)[0].cuts
  assert.deepEqual([a.frames, b.frames, b.actors[0].pose, b.actors[1].pose], [72, 72, 'stand', 'sit'])
  assert.deepEqual(result.report.changes.map((d) => d.field), ['2번 배우 · 배우 2', '길이', '길이'])
  while (first.cuts.length < 10) first.cuts.push(following(first.cuts[0]))
  assert.equal(total(shots(plan('첫 씬의 각 컷 60초', p).next)[0].cuts), 14400)
  first.cuts.push(following(first.cuts[0]))
  assert.throws(() => plan('첫 씬의 각 컷 60초', p), /10분/)
})

test('카메라 좌표와 렌즈 상하한을 검증한다', () => {
  const p = fixture()
  const { next } = plan('첫 씬 8mm로 하고 카메라 전진, 두 번째 씬 300mm로 하고 카메라 횡이동, 마지막 씬은 카메라 상승', p)
  const [a, b, , d] = primary(next)
  assert.deepEqual([a.camera.lens, b.camera.lens, b.camera.move, d.camera.move], [8, 300, 'truck', 'crane'])
  assert.ok(a.camera.to[2] < a.camera.from[2])
  assert.equal(b.camera.to[0], b.camera.from[0] + 1.5)
  assert.equal(d.camera.to[1], d.camera.from[1] + 1.4)
  primary(p)[2].camera.from[0] = 99
  assert.throws(() => plan('모든 씬은 카메라 횡이동', p), /좌표/)
})

test('직접 작성한 블록과 모델별 원문·승인 참조·분기·대상 밖 씬과 편집판은 보존한다', () => {
  const p = fixture()
  const [first, second] = shots(p)
  first.mode = 'raw'
  assert.throws(() => plan('첫 씬 50mm', p), /원문/)
  first.originals[rawKey(first)] = '직접 작성한 원문'
  first.fields.scene = '수동으로 편집한 촬영 설명'
  first.refs = [{ name: '승인 시트', id: crypto.randomUUID(), hash: 'a'.repeat(64), approved: true }]
  first.branch = { kind: 'incremental_edit', take: crypto.randomUUID(), hash: 'b'.repeat(64) }
  second.fields.action_timeline = '행동 메모'
  const before = structuredClone(p)
  const { next, report } = plan('1번과 2번 씬의 렌즈 50mm, 배우는 달리기로', p)
  const [a, b, ...rest] = shots(next)
  assert.deepEqual(p, before)
  assert.equal(rawOf(a), rawOf(first))
  assert.deepEqual([a.originals, a.branch, a.refs], [first.originals, first.branch, first.refs])
  assert.equal(a.fields.scene, first.fields.scene)
  assert.equal(b.fields.action_timeline, second.fields.action_timeline)
  assert.match(a.fields.action_timeline, /달리기/)
  assert.match(b.fields.scene, /50mm/)
  assert.deepEqual(rest, shots(p).slice(2))
  assert.deepEqual([next.current, next.timeline], [p.current, p.timeline])
  assert.deepEqual([report.scenes, report.cuts, report.clips, report.automatic], [2, 2, 0, 2])
  assert.deepEqual(makeBoard(next), makeBoard(p))
  assert.deepEqual(checkBoard(makeBoard(next)), {
    overlap: 0, reverse: 0, orphan: 0, spacing: 0, incomplete: 0, valid: true,
  })
})

test('반복 원본 중 지정한 컷의 원음만 변경하고 자막·효과·교체 음성과 원본 구간을 지킨다', () => {
  const p = fixture()
  const c = p.timeline.clips[1]
  c.volume = 75
  c.script = '같이'
  c.patches = [{ start: 18, end: 28, word: '같이', reading: '가치', sound: null }]
  c.sound = { rel: '배경.wav', hash: 'b'.repeat(64) }
  c.fadeIn = 6
  p.timeline.cues = [{ lang: 'ko', start: 10, end: 78, text: '대화' }]
  p.timeline.overlays = [{ at: 40, take: c.take, start: 20, end: 40, x: 0, y: 0, scale: 100, opacity: 100 }]
  assert.throws(() => plan('1~2번 컷 음소거', p), /별도 음향/)
  const { next, report } = plan('2번 컷의 원음을 꺼 주세요', p)
  const expected = structuredClone(p)
  expected.timeline.clips[1].volume = 0
  assert.deepEqual(next, expected)
  assert.equal(editProblem(next.timeline), '')
  assert.equal(spans(next.timeline.clips).frames, 144)
  assert.deepEqual([report.clips, report.keptClips, report.keptScenes], [1, 2, 4])
  assert.deepEqual(volumes(plan('타임라인에서 두 번째 컷 원음 음소거 해제', next).next), [100, 100, 100])
  p.timeline.cues[0].end = 145
  assert.throws(() => plan('첫 씬 50mm, 첫 컷은 무음', p), /자막/)
  assert.throws(() => plan('첫 컷은 무음', startProduction()), /조립/)
})
