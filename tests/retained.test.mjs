import { test } from 'node:test'
import assert from 'node:assert/strict'
import { emptyAssembly, makeClip, retainPlan, retainResult, splitAt } from '../src/production/timeline.ts'

const source = { id: 'a', camera: true, received: true, first: 0, frames: 72, width: 854, height: 480 }
const camera = { ...source, id: 'b', received: false }
const edit = (s = source) => ({
  ...emptyAssembly('16:9'),
  burn: false,
  clips: [makeClip(s)],
})
const plan = (a, sources = [source]) => {
  const result = retainPlan(a, sources)
  assert.ok(result?.reason.trim())
  return result.mode
}

test('별도 자막과 대본 수정, 컷 분할과 경계 이동은 인계 MP4 전체를 유지한다', () => {
  const a = edit()
  splitAt(a, 24)
  splitAt(a, 48)
  a.clips[0].end = a.clips[1].start = 25
  a.clips[0].script = '새 대본'
  a.clips[1].captions[0] = '수정한 자막'
  a.cues = [{ lang: 'ja', start: 1, end: 49, text: '夏' }]
  a.overlays = []
  Object.assign(a.clips[2], { level: 0, motion: [], fadeIn: 0, fadeOut: 0, audioIn: 0, audioOut: 0 })
  const before = structuredClone(a)
  assert.equal(plan(a, [camera, source]), 'master')
  assert.deepEqual(a, before)
})

test('원음 크기, 추가 소리, 음성 교체, 음향 페이드 각각 화면만 유지한다', () => {
  for (const change of [
    { volume: 0 }, { volume: 101 }, { audioIn: 1 }, { audioOut: 1 },
    { sound: { rel: '효과음.wav', hash: 's' }, level: 0 },
    { script: '밤', patches: [{ start: 24, end: 26, word: '밤', reading: '밤', sound: null }] },
  ]) {
    const a = edit()
    splitAt(a, 24)
    Object.assign(a.clips[1], change)
    assert.equal(plan(a), 'video')
    assert.match(retainPlan(a, [source]).reason, /2번 컷/)
  }
})

test('자막이 없어도 입히기가 켜지면 전체 렌더하고 화면 변경은 소리 변경보다 우선한다', () => {
  const a = edit()
  assert.equal(plan({ ...a, burn: true }), 'render')
  splitAt(a, 24)
  a.clips[0].volume = 80
  const layer = { take: source.id, at: 0, start: 0, end: 6, x: 0, y: 0, scale: 50, opacity: 100 }
  assert.equal(plan({ ...a, overlays: [layer] }), 'render')
  const motion = [{ at: 0, x: 0, y: 0, scale: 100, rotation: 0, opacity: 100, speed: 100 }]
  for (const change of [{ fadeIn: 1 }, { fadeOut: 1 }, { motion }]) {
    assert.equal(plan({ ...a, clips: [a.clips[0], { ...a.clips[1], ...change }] }), 'render')
  }
})

test('일부만 확인한 원본과 트림, 빈틈, 중복, 순서 변경은 총길이가 같아도 전체 렌더한다', () => {
  const partial = { ...source, first: 1 }
  assert.equal(plan(edit(partial), [partial]), 'render')
  for (const ranges of [
    [[1, 72]], [[0, 71]], [[0, 73]], [[0, 24], [25, 72]], [[0, 24], [23, 72]],
    [[0, 24], [0, 24], [48, 72]], [[24, 72], [0, 24]], [[0, 24], [24, 24], [24, 72]],
  ]) {
    const clips = ranges.map(([start, end]) => ({ ...makeClip(source), start, end }))
    assert.equal(plan({ ...edit(), clips }), 'render')
  }
})

test('가로, 세로, 정사각형의 실제 출력 픽셀 크기를 대조한다', () => {
  for (const [size, long] of [[480, 854], [720, 1280], [1080, 1920]]) {
    for (const [aspect, width, height] of [['16:9', long, size], ['9:16', size, long], ['1:1', size, size]]) {
      const a = { ...edit(), size, aspect }
      const s = { ...source, width, height }
      assert.equal(plan(a, [s]), 'master')
      assert.equal(plan(a, [{ ...s, width: width - 1 }]), 'render')
      assert.equal(plan(a, [{ ...s, height: height + 1 }]), 'render')
    }
  }
})

test('일반 촬영본과 생성본에는 안내를 생략하고 인계 영상에 다른 원본을 섞으면 전체 렌더한다', () => {
  const generated = { id: 'c', first: 0, frames: 72 }
  const other = { ...source, id: 'd' }
  const list = [source, camera, generated, other]
  assert.equal(retainPlan(emptyAssembly('16:9'), list), undefined)
  for (const s of [camera, generated]) assert.equal(retainPlan(edit(s), list), undefined)
  for (const s of [camera, generated, other]) {
    const a = edit()
    splitAt(a, 36)
    a.clips[0].take = s.id
    assert.equal(plan(a, list), 'render')
    assert.equal(plan({ ...a, clips: a.clips.reverse() }), 'render')
  }
})

test('301컷 43,212프레임의 마지막 컷까지 소리와 화면을 확인한다', () => {
  const s = { ...source, frames: 43212 }
  const a = edit(s)
  a.clips = Array.from({ length: 301 }, (_, i) => ({
    ...makeClip(s), start: i * 144, end: Math.min((i + 1) * 144, s.frames),
  }))
  assert.equal(plan(a, [s]), 'master')
  a.clips.at(-1).audioOut = 1
  assert.equal(plan(a, [s]), 'video')
  a.clips.at(-1).end--
  assert.equal(plan(a, [s]), 'render')
})

test('마지막 결과는 최종 영수증만 따르고 미출력과 과거 직접 납품을 구별한다', () => {
  const final = { rev: 8, hash: 'mp4' }
  const origin = { id: 4, rev: 3, hash: final.hash }
  assert.equal(retainResult(undefined, true), undefined)
  assert.equal(retainResult(final, false), undefined)
  assert.equal(retainResult(final, true), 'render')
  assert.equal(retainResult({ ...final, origin }, true), undefined)
  for (const mode of ['master', 'video']) {
    const retained = { mode, source: source.id, sha256: 'mp4', archive: 'otioz' }
    assert.equal(retainResult({ ...final, retained }, true), mode)
    assert.equal(retainResult({ ...final, retained, origin }, true), undefined)
  }
})
