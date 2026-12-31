import { test } from 'node:test'
import assert from 'node:assert/strict'
import { addScene, current, startProduction } from '../src/production/production.ts'
import { branchDraft, sourceVersion } from '../src/production/frames.ts'
import { checkPatch, makeClip, point, spans, trimRange } from '../src/production/timeline.ts'
import { revisionFrame, revisionRoute, revisionTarget, speechWindow } from '../src/production/revision.ts'

function setup() {
  const body = startProduction()
  const other = body.current
  addScene(body, true, false)
  const shot = current(body).shot
  body.current = other
  const src = { id: 'selected', scene: shot.id, version: 1, proof: 'verified', first: 12, frames: 60 }
  const take = {
    id: src.id, hash: 'a'.repeat(64), status: 'passed', locked: true, kind: 'video',
    scores: { proof: src.proof, notes: [], comment: '' },
  }
  const v = { ...shot, id: 'v1', scene: shot.id, raw: '발행 원문', number: 1, results: [take] }
  const versions = [
    { ...v, id: 'other', scene: other, results: [{ ...take, id: 'unrelated' }] },
    { ...v, id: 'v2', number: 2, results: [{ ...take, id: 'recent' }] },
    v,
  ]
  body.timeline = { clips: [makeClip(src), { ...makeClip(src), start: 20, end: 46 }] }
  const { entries } = spans(body.timeline.clips)
  return { body, versions, src, shot, entries, hit: point(entries, 53) }
}

test('다른 씬, 같은 테이크의 두 번째 컷에서 원본 25번으로 왕복한다', () => {
  const { body, versions, src, entries, hit } = setup()
  const route = revisionRoute(body, versions, hit, src)
  assert.notEqual(route.body.current, body.current)
  assert.equal(current(route.body).code, 'B02-S01')
  assert.equal(route.body.blocks, body.blocks)
  assert.equal(route.body.timeline, body.timeline)
  assert.deepEqual(route.origin, { scene: src.scene, take: src.id, index: 1, source: 25 })
  assert.equal(revisionFrame(entries, route.origin), 53)
  assert.equal(revisionFrame(entries, { ...route.origin, source: 46 }), 0)
  assert.equal(revisionFrame(entries, { ...route.origin, take: 'other' }), 0)
})

test('선택한 판만 분기하고 다른 씬과 잠근 결과, 편집판은 유지한다', () => {
  const { body, versions, src, shot, hit } = setup()
  const before = structuredClone({ body, versions })
  const subject = revisionTarget(body, versions, src)
  assert.equal(subject.version.id, 'v1')
  const draft = structuredClone(revisionRoute(body, versions, hit, src).body)
  const selected = current(draft).shot
  for (const kind of ['incremental_edit', 'fresh_root']) {
    const version = sourceVersion(subject, kind, versions)
    branchDraft(selected, { version, take: subject.take }, kind, subject.take.scores, shot)
    assert.deepEqual(selected.branch, { kind, take: src.id, hash: subject.take.hash })
    assert.deepEqual(draft.blocks[0], before.body.blocks[0])
    assert.deepEqual(draft.timeline, before.body.timeline)
    assert.deepEqual({ body, versions }, before)
  }
})

test('촬영본과 바뀐 판정, 잠금, 씬, 테이크, 오래된 선택에는 대체 목적지가 없다', () => {
  const { body, versions, src, hit } = setup()
  for (const change of [{ camera: true }, { proof: 'old' }, { version: 2 }, { scene: body.current }, { id: 'recent' }])
    assert.equal(revisionRoute(body, versions, hit, { ...src, ...change }), undefined)
  for (const change of [{ locked: false }, { status: 'rejected' }, { kind: 'image' }, { scores: null }]) {
    const list = structuredClone(versions)
    Object.assign(list.at(-1).results[0], change)
    assert.equal(revisionRoute(body, list, hit, src), undefined)
  }
  assert.equal(revisionRoute(structuredClone(body), versions, hit, src), undefined)
})

test('트림 승인 범위와 기존 발음 양쪽 경계에서 교체 후보가 겹치지 않는다', () => {
  const { src, hit } = setup()
  const patch = { start: 30, end: 40, word: '같이', reading: '가치', sound: null }
  const clip = { ...hit.clip, script: patch.word, patches: [patch] }
  assert.deepEqual(trimRange(clip, src), { min: 12, max: 60, latestStart: 30, earliestEnd: 40 })
  assert.deepEqual(speechWindow(clip, hit.source), { start: 25, end: 30, existing: false })
  for (let frame = clip.start; frame < clip.end; frame++) {
    const part = speechWindow(clip, frame)
    if (frame >= 30 && frame < 40) assert.deepEqual(part, { start: 30, end: 40, existing: true })
    else assert.equal(checkPatch(clip, { ...patch, ...part }), '')
  }
})
