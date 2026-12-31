import { test } from 'node:test'
import { readFileSync } from 'node:fs'
import { join } from 'node:path'
import assert from 'node:assert/strict'
import {
  continuityRequest, defaultPair, inspectPair, metadata, references, routeText, sameSettings, validSettings, videoOptions,
} from '../src/production/continuity.ts'

const hash = 'a'.repeat(64)
const digest = 'b'.repeat(64)
const scenes = ['s1', 's2', 's3'].map((id) => ({ id, title: '장소' }))
const take = (id) => ({ id, code: 'T001', kind: 'video', hash, file: id + '.mp4' })
const body = { blocks: [{ scenes: scenes.slice(0, 2) }, { scenes: scenes.slice(2) }] }
const versions = [
  { id: 'v3', scene: 's3', number: 1, results: [take('c')] },
  { id: 'v2', scene: 's2', number: 1, results: [take('b')] },
  { id: 'v1', scene: 's1', number: 1, results: [take('a'), take('next'), { ...take('photo'), kind: 'image' }] },
]
const options = videoOptions(body, versions)
const pair = [options[0], options[2]]
const proof = (v) => ({ id: v.take.id, version: v.version.id, hash, proof: digest, fps: 24, right: 8 })
const accepted = async (q) => proof(pair.find((v) => v.take.id === q.request.id))
const sheet = (role, hash) => ({ approved: true, role, hash })
const actor = { name: '하늘', from: [0, 0, 0], to: [2, 0, 0], pose: 'walk' }
const direction = { frames: 5, local: 2, actors: [actor], set: { width: 2, height: 3, depth: 4 } }
const shot = {
  refs: [sheet('character', hash), sheet('costume', digest), sheet('space', hash), sheet('anchor', digest)],
  direction, place: '실내', costume: '청색 셔츠',
}
const settings = {
  frames: [7, 0], parallel: false, threshold: 12, step: 3,
  regions: Object.fromEntries(['person', 'costume', 'motion', 'space'].map((k) => [k, [[0, 0, 100, 100], [10, 10, 60, 90]]])),
}
const picture = (frame) => ({ frame, hash, sample: digest, image: 'data:image/png;base64,fixture' })
const sides = [7, 0].map((n) => ({
  ...picture(n), count: 8, neighbor: picture(n === 7 ? 4 : 3), movement: { energy: 0, shift: null },
}))

test('씬 순으로 등록 영상만 고르고 같은 씬의 다른 테이크는 건너뛴다', () => {
  assert.deepEqual(options.map((x) => x.take.id), ['a', 'next', 'b', 'c'])
  assert.match(options[3].label, /B02-S01/)
  assert.deepEqual(defaultPair(options, 'next'), ['next', 'b'])
  assert.deepEqual(defaultPair(options, 'b'), ['b', 'c'])
  assert.deepEqual(defaultPair(options, 'c'), ['c', 'a'])
  assert.deepEqual(defaultPair(options.slice(0, 2), 'a'), ['a', ''])
  assert.deepEqual(defaultPair([], 'a'), ['', ''])
})

test('검수 자료를 하나씩 확인하고 같은 씬·바뀐 판·원본·누락된 근거를 거부한다', async () => {
  let inFlight = 0
  const calls = []
  const endpoints = await inspectPair(async (q) => {
    assert.equal(inFlight++, 0)
    calls.push(q)
    const output = await accepted(q)
    inFlight--
    return output
  }, pair)
  assert.deepEqual(calls.map((q) => [q.op, q.request.kind, q.request.id]), [['take', 'inspect', 'a'], ['take', 'inspect', 'b']])
  assert.deepEqual(endpoints.map((e) => [e.scene, e.version]), [['s1', 'v1'], ['s2', 'v2']])
  await assert.rejects(inspectPair(accepted, options.slice(0, 2)), /다른 씬/)
  for (const change of [{ id: 'x' }, { version: 'old' }, { hash: digest }, { proof: null }, { right: 0 }, { fps: 25 }]) {
    await assert.rejects(inspectPair(async (q) => ({ ...await accepted(q), ...change }), pair), /기준 씬/)
  }
  await assert.rejects(inspectPair(async (q) => {
    if (q.request.id === 'b') throw Error('영상 누락')
    return accepted(q)
  }, pair), /비교 씬.*영상 누락/)
})

test('참조 역할·원본 지문·발행 설명과 세트 치수를 따로 대조한다', () => {
  const other = structuredClone(shot)
  other.refs.reverse()
  for (const k of ['person', 'costume', 'space']) {
    assert.equal(metadata([shot, other], k).changed, false)
    assert.equal(metadata([shot, other], k).missing, false)
  }
  other.refs.find((s) => s.role === 'character').hash = digest
  assert.equal(metadata([shot, other], 'person').changed, true)
  assert.equal(metadata([shot, other], 'costume').changed, false)
  other.costume = '회색 셔츠'
  assert.match(metadata([shot, other], 'costume').reasons.join(' '), /의상 설명 차이/)
  other.direction.set.width = 8
  other.place = '광장'
  const space = metadata([shot, other], 'space')
  assert.equal(space.changed, true)
  assert.match(space.reasons.join(' '), /장소 설명 차이.*세트 크기 차이/)
  assert.equal(references(other, 'space').length, 2)
  other.refs.find((s) => s.role === 'costume').hash = hash
  assert.match(metadata([shot, other], 'costume').reasons[0], /지문 차이/)
})

test('참조가 비었거나 승인·지문이 없으면 일치로 만들지 않는다', () => {
  for (const k of ['person', 'costume', 'space']) {
    for (const refs of [undefined, [], shot.refs.map((r) => ({ ...r, approved: false })), shot.refs.map((r) => ({ ...r, hash: '' }))]) {
      const other = { ...shot, refs }
      assert.equal(metadata([other, shot], k).missing, true)
      assert.equal(metadata([other, other], k).missing, true)
    }
  }
  assert.equal(metadata([shot, { ...shot, direction: null }], 'space').missing, true)
})

test('선택한 프레임의 실제 보간 위치와 진행 방향·자세를 대조한다', () => {
  const other = structuredClone(shot)
  assert.equal(metadata([shot, other], 'motion').changed, false)
  assert.match(routeText(shot)[0], /\(1, 0, 0\) m/)
  other.direction.local = 0
  other.direction.actors = [{ ...actor, from: [2, 0, 0], to: [0, 0, 0], pose: 'run' }]
  const result = metadata([shot, other], 'motion')
  assert.equal(result.changed, true)
  assert.equal(result.missing, false)
  assert.match(result.reasons[0], /1\.00 m.*방향 반전.*동작 변경/)
  assert.equal(metadata([shot, { direction: null }], 'motion').missing, true)
  other.direction.actors = [actor, actor]
  assert.match(metadata([shot, other], 'motion').reasons[0], /중복/)
  other.direction.actors = []
  assert.equal(metadata([shot, other], 'motion').missing, true)
})

test('좌우 프레임, 검사 방향, 간격, 임계치, 양쪽 영역은 모두 재대조 조건이다', () => {
  assert.equal(validSettings(settings, sides), true)
  assert.equal(sameSettings(settings, structuredClone(settings)), true)
  for (const change of [{ frames: [0, 1] }, { parallel: true }, { step: 5 }, { threshold: 15 }])
    assert.equal(sameSettings(settings, { ...settings, ...change }), false)
  for (const [key, region] of Object.entries(settings.regions)) {
    for (const i of [0, 1]) {
      const draft = structuredClone(settings)
      draft.regions[key][i][2] = region[i][2] - 1
      assert.equal(sameSettings(settings, draft), false)
      draft.regions[key][i] = [91, 20, 10, 20]
      assert.equal(validSettings(draft, sides), false)
    }
  }
  for (const change of [{ frames: [8, 2] }, { frames: [0, -1] }, { threshold: 0 }, { step: 25 }, { step: NaN }, { threshold: 0.5 }])
    assert.equal(validSettings({ ...settings, ...change }, sides), false)
})

const archive = process.env.STUDIO_CONTINUITY_DRAFTS
test('잠금 테이크 두 발행판에서 참조 일치와 컷 경계의 위치 차이를 구별한다', { skip: !archive }, () => {
  function published(file, local) {
    const { draft } = JSON.parse(readFileSync(join(archive, file), 'utf8'))
    assert.equal(draft.cuts.length, 1)
    const cut = draft.cuts[0]
    assert.ok(local < cut.frames)
    return { ...draft.fields, refs: draft.refs, direction: { ...cut, local } }
  }
  const a = published('B01-S01_v002_564bd279.json', 59)
  const b = published('B01-S02_v001_c7f7b4dc.json', 0)
  for (const cue of ['person', 'costume', 'space']) {
    const info = metadata([a, b], cue)
    assert.equal(info.missing, false)
    assert.equal(info.reasons[0], '참조 지문 일치')
  }
  assert.match(routeText(a)[0], /\(0\.52, 0, 0\.22\) m/)
  assert.match(routeText(b)[0], /\(-0\.88, 0, 0\.38\) m/)
  const route = metadata([a, b], 'motion')
  assert.equal(route.changed, true)
  assert.equal(route.missing, false)
  assert.deepEqual(route.reasons, ['배우 1 · 위치 차이 1.41 m'])
})

test('다른 쌍이나 설정의 늦은 응답과 잘못된 근거 위치를 표시하지 않는다', async () => {
  const endpoints = await inspectPair(accepted, pair)
  const report = { pair: endpoints, run: hash, settings, sides, rev: 3 }
  const action = { kind: 'scan', settings, rev: 2 }
  const actual = await continuityRequest(async (q) => {
    assert.deepEqual(q, { op: 'changes', request: { kind: 'continuity', pair: endpoints, action } })
    return report
  }, endpoints, action)
  assert.equal(actual, report)
  for (const change of [
    { pair: [...endpoints].reverse() }, { rev: 1 }, { settings: { ...settings, threshold: 18 } },
    { sides: [sides[0], { ...sides[1], frame: 3 }] },
    { sides: [{ ...sides[0], neighbor: picture(6) }, sides[1]] },
    { sides: [sides[0], { ...sides[1], image: 'https://invalid.example' }] },
  ]) await assert.rejects(continuityRequest(async () => ({ ...report, ...change }), endpoints, action), /근거/)
  await assert.rejects(continuityRequest(async () => report, endpoints,
    { kind: 'mark', rev: 2, run: digest, cue: 'space', decision: 'allow' }), /근거/)
})
