import { test } from 'node:test'
import assert from 'node:assert/strict'
import {
  fadeLimit,
  keyframeShortcut,
  loadWaveform,
  motionAt,
  newOverlay,
  overlayEnd,
  planOverlay,
  putMotion,
} from '../src/production/effects.ts'
import { emptyAssembly, makeClip, point, spans } from '../src/production/timeline.ts'

const source = { id: 'a', model: 'Kling 4.5', first: 12, frames: 60 }
const camera = { id: 'b', camera: true, model: '촬영 원본', first: 7, frames: 67 }
const edit = () => ({
  ...emptyAssembly('16:9'),
  clips: [makeClip(source), makeClip(camera), { ...makeClip(camera), start: 11 }],
})
const key = (at, props) => ({ at, x: 0, y: 0, scale: 100, opacity: 100, rotation: 0, speed: 100, ...props })
const layer = (at, length) => ({
  take: source.id,
  at,
  start: 12,
  end: 12 + length,
  x: 0,
  y: 0,
  scale: 50,
  opacity: 100,
})

test('이전 판 조회와 기본값 계산은 선택 필드를 추가하지 않는다', () => {
  const a = edit()
  const old = structuredClone(a)
  assert.deepEqual(motionAt(a.clips[0].motion ?? [], 17), key(17))
  assert.equal(fadeLimit(a.clips[0], 'fadeIn'), 48)
  assert.equal(typeof planOverlay(a, source, layer(50, 4)), 'object')
  assert.deepEqual(a, old)
})

test('첫 컷 35%에서 100%까지 보간하고 원본 시간과 나머지 두 컷을 유지한다', () => {
  const a = edit()
  const before = structuredClone(a)
  const first = a.clips[0]
  first.motion = putMotion(first, key(47))
  first.motion = putMotion(first, key(0, { opacity: 35 }))
  assert.deepEqual(
    first.motion.map((k) => k.at),
    [0, 47]
  )
  assert.equal(motionAt(first.motion, 0).opacity, 35)
  assert.equal(motionAt(first.motion, 24).opacity, 68)
  assert.equal(motionAt(first.motion, 47).opacity, 100)
  const { entries, frames } = spans(a.clips)
  assert.equal(frames, 164)
  assert.equal(point(entries, 0).source, 12)
  assert.equal(point(entries, 47).source, 59)
  assert.equal(point(entries, 48).source, 7)
  assert.deepEqual({ ...a, clips: a.clips.map(({ motion, ...c }) => c) }, before)
})

test('두 키 사이의 여섯 값과 양끝의 고정값을 새 위치에 복사한다', () => {
  const a = key(4, { x: -100, y: 50, scale: 50, rotation: -360, opacity: 0, speed: 25 })
  const b = key(12, { x: 100, y: -50, scale: 300, rotation: 360, opacity: 91, speed: 400 })
  const keys = [a, b]
  assert.deepEqual(motionAt(keys, 1), { ...a, at: 1 })
  assert.deepEqual(motionAt(keys, 8), key(8, { scale: 175, opacity: 46, speed: 213 }))
  assert.deepEqual(motionAt(keys, 14), { ...b, at: 14 })
  assert.deepEqual(motionAt([a], 10), { ...a, at: 10 })
  assert.notEqual(motionAt(keys, 4), a)
})

test('키프레임은 정수 범위와 컷 안의 마지막 한 프레임까지 허용한다', () => {
  const clip = { ...makeClip(source), start: 59 }
  const bounds = {
    x: [-100, 100],
    y: [-100, 100],
    scale: [10, 300],
    opacity: [0, 100],
    rotation: [-360, 360],
    speed: [25, 400],
    at: [0, 0],
  }
  for (const [field, [lo, hi]] of Object.entries(bounds)) {
    for (const n of [lo, hi]) assert.ok(putMotion(clip, key(0, { [field]: n })), field)
    for (const n of [lo - 1, hi + 1, lo + 0.1, NaN, Infinity])
      assert.equal(putMotion(clip, key(0, { [field]: n })), null, field)
  }
})

test('키프레임을 옮길 때 이웃을 보존하고 같은 위치의 중복 추가를 거절한다', () => {
  const motion = [key(0), key(18, { x: 51 }), key(31)]
  const clip = { ...makeClip(source), motion }
  assert.equal(putMotion(clip, key(18)), null)
  assert.equal(putMotion(clip, key(31), 18), null)
  assert.equal(putMotion(clip, key(10), 11), null)
  assert.deepEqual(putMotion(clip, { ...motion[1], at: 47 }, 18), [key(0), key(31), key(47, { x: 51 })])
  assert.deepEqual(clip.motion, [key(0), key(18, { x: 51 }), key(31)])
})

test('키프레임 32개에서 수정과 이동은 허용하고 추가만 차단한다', () => {
  const clip = { ...makeClip(source), motion: Array.from({ length: 31 }, (_, i) => key(i)) }
  clip.motion = putMotion(clip, key(31))
  assert.equal(clip.motion.length, 32)
  assert.equal(putMotion(clip, key(32)), null)
  assert.equal(putMotion(clip, key(1, { speed: 400 }), 1)[1].speed, 400)
  assert.equal(putMotion(clip, key(47), 31).at(-1).at, 47)
})

test('영상과 음향 페이드 길이는 반대쪽 페이드만 차감한다', () => {
  const clip = { ...makeClip(source), fadeIn: 12, fadeOut: 36, audioIn: 48 }
  assert.equal(fadeLimit(clip, 'fadeIn'), 12)
  assert.equal(fadeLimit(clip, 'fadeOut'), 36)
  assert.equal(fadeLimit(clip, 'audioIn'), 48)
  assert.equal(fadeLimit(clip, 'audioOut'), 0)
  assert.equal(fadeLimit({ ...clip, end: 13 }, 'fadeIn'), 0)
})

test('파형 탐색과 선택 키 이동을 구분하고 컷 양끝에서 멈춘다', () => {
  const press = (key, at, flags) => keyframeShortcut({ key, altKey: false, ...flags }, at, 48)
  assert.deepEqual(press('Home', 20), { to: 0, move: false })
  assert.deepEqual(press('End', 20), { to: 47, move: false })
  assert.deepEqual(press('ArrowLeft', 0), { to: 0, move: false })
  assert.deepEqual(press('ArrowRight', 11), { to: 12, move: false })
  assert.deepEqual(press('ArrowRight', 12, { shiftKey: true }), { to: 14, move: false })
  assert.deepEqual(press('ArrowRight', 14, { shiftKey: true }), { to: 17, move: false })
  assert.deepEqual(press('ArrowLeft', 10, { altKey: true }), { to: 9, move: true })
  assert.deepEqual(press('ArrowRight', 47, { altKey: true }), { to: 47, move: true })
})

test('단축키는 한글 조합과 전역 명령을 가로채지 않고 추가·삭제 반복을 막는다', () => {
  for (const key of ['Delete', 'Backspace']) assert.equal(keyframeShortcut({ key }, 0, 1), 'remove')
  assert.equal(keyframeShortcut({ code: 'KeyK', key: 'ㅏ' }, 0, 1), 'add')
  for (const flag of ['isComposing', 'metaKey', 'ctrlKey', 'altKey', 'repeat', 'defaultPrevented']) {
    for (const key of ['k', 'Delete', 'Backspace'])
      assert.equal(keyframeShortcut({ key, [flag]: true }, 0, 1), undefined)
  }
  assert.equal(keyframeShortcut({ key: ' ' }, 0, 1), undefined)
})

test('겹침 초안은 승인된 원본 시작부터 다음 겹침이나 전체 영상 끝까지만 잡는다', () => {
  assert.deepEqual(newOverlay(source, 0, 164, []), layer(0, 48))
  assert.deepEqual(newOverlay(source, 36, 164, [layer(64, 8), layer(54, 6)]), layer(36, 18))
  assert.deepEqual(newOverlay(source, 163, 164, []), layer(163, 1))
  const v = newOverlay(camera, 40, 164, [])
  assert.deepEqual([v.start, v.end, overlayEnd(v)], [7, 67, 100])
  assert.deepEqual(planOverlay(edit(), camera, v).overlays, [v])
})

test('겹침 원본의 승인 범위, 출력 범위와 정수 배치를 모두 검사한다', () => {
  const a = edit()
  const v = layer(116, 48)
  assert.deepEqual(planOverlay(a, source, v).overlays, [v])
  for (const change of [
    { start: 11 },
    { end: 61 },
    { end: 12 },
    { start: 17, end: 16 },
    { start: 13.5 },
    { at: -1 },
    { at: 117 },
    { at: 8.5 },
    { scale: 9 },
    { scale: 301 },
    { opacity: 101 },
    { x: -101 },
    { y: 101 },
    { opacity: 0.5 },
  ])
    assert.equal(typeof planOverlay(a, source, { ...v, ...change }), 'string')
  for (const s of [camera, undefined, { ...source, first: 60 }]) assert.match(planOverlay(a, s, v), /원본/)
})

test('겹침의 양끝은 맞닿아도 되며 1프레임이라도 겹치면 추가와 수정을 막는다', () => {
  const a = { ...edit(), overlays: [layer(10, 10), layer(30, 10)] }
  const before = structuredClone(a)
  assert.deepEqual(planOverlay(a, source, layer(20, 10)).overlays, [
    layer(10, 10),
    layer(20, 10),
    layer(30, 10),
  ])
  for (const v of [layer(9, 2), layer(10, 10), layer(12, 1), layer(19, 2), layer(20, 11), layer(5, 43)])
    assert.match(planOverlay(a, source, v), /겹칩니다/)
  assert.match(planOverlay(a, source, layer(29, 2), 0), /겹칩니다/)
  const moved = { ...layer(40, 8), x: -20, y: 35, scale: 64, opacity: 58 }
  assert.deepEqual(planOverlay(a, source, moved, 0).overlays, [layer(30, 10), moved])
  assert.deepEqual(a, before)
})

test('겹침 32개 상한과 초안 모델의 출력 제한을 지킨다', () => {
  const a = { ...edit(), size: 1080, overlays: Array.from({ length: 31 }, (_, i) => layer(i, 1)) }
  a.overlays = planOverlay(a, source, layer(31, 1)).overlays
  assert.equal(a.overlays.length, 32)
  assert.match(planOverlay(a, source, layer(32, 1)), /32개/)
  assert.equal(planOverlay(a, source, layer(32, 1), 0).size, 1080)
  assert.equal(planOverlay(a, { ...source, model: 'Seedance' }, layer(32, 1), 0).size, 480)
  assert.equal(a.size, 1080)
})

test('파형에 트림한 원본 구간만 요청하고 표본과 무음을 구별한다', async () => {
  const clip = { ...makeClip(camera), start: 20, end: 36, volume: 0, motion: [key(0, { speed: 200 })] }
  const peaks = Array.from({ length: 96 }, (_, i) => i / 95)
  const result = await loadWaveform(async (task) => {
    assert.deepEqual(task, { op: 'timeline', request: { kind: 'waveform', id: 'b', start: 20, end: 36 } })
    return { peaks, silent: false }
  }, clip)
  assert.deepEqual(result, peaks)
  assert.deepEqual(await loadWaveform(async () => ({ peaks: [0, 0], silent: true }), clip), [])
})

test('실패, 미지원과 잘못된 파형 표본을 무음으로 표시하지 않는다', async () => {
  for (const peaks of [[], null, [0, NaN], [1.1], [-0.1], ['0.5']])
    await assert.rejects(
      loadWaveform(async () => ({ peaks, silent: false }), makeClip(source)),
      /파형/
    )
  await assert.rejects(
    loadWaveform(async () => {
      throw Error('권한 없음')
    }, makeClip(source)),
    /권한 없음/
  )
})
