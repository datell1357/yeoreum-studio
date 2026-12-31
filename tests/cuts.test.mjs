import assert from 'node:assert/strict'
import test from 'node:test'
import { splitAt, editProblem, spans, makeClip, assemble } from '../src/production/timeline.ts'
import { editingOrder } from '../src/production/editing-orders.ts'
const s = { id: 'a', scene: 's', first: 12, frames: 72, speech: { script: '한 줄' } }
const make = () => ({
  aspect: '16:9',
  burn: true,
  size: 480,
  clips: [makeClip(s)],
  cues: [{ lang: 'ko', start: 12, end: 44, text: '문구' }],
})
test('절대 자막 구간과 소스 시각을 보존해 분할', () => {
  const edit = make()
  splitAt(edit, 20)
  assert.deepEqual(
    edit.clips.map(({ start, end, script }) => [start, end, script]),
    [
      [12, 32, '한 줄'],
      [32, 72, ''],
    ]
  )
  assert.deepEqual(edit.cues, make().cues)
  assert.equal(spans(edit.clips).frames, 60)
  assert.throws(() => splitAt(edit, 20))
  edit.clips.pop()
  assert.match(editProblem(edit), /자막/)
  assert.deepEqual(assemble([{ ...s, camera: true }]), [])
})
test('효과와 교체 구간을 잘라 버리지 않음', () => {
  const e = make(),
    c = e.clips[0]
  c.patches = [{ start: 18, end: 28 }]
  assert.throws(() => splitAt(e, 10))
  assert.equal(c.end, 72)
  c.fadeOut = 60
  assert.throws(() => splitAt(e, 25))
  c.fadeOut = 3
  splitAt(e, 3)
  assert.equal(e.clips[1].patches.length, 1)
  assert.equal(c.script, '')
  assert.equal(e.clips[1].fadeOut, 3)
})
test('새 편집 지시 확인 전 원본 유지', async () => {
  const timeline = make()
  const session = {
    ready: true,
    phase: 6,
    flags: { current: {} },
    latest: { current: { timeline } },
    delivery: {},
    query: async () => ({ list: [s] }),
  }
  const r = await editingOrder('20프레임에서 분할해줘', session)
  assert.equal(r.next.clips.length, 2)
  assert.equal(timeline.clips.length, 1)
  const p = await editingOrder('/구간자막 en 10 20 Hi', session)
  assert.equal(p.next.cues.length, 2)
  await assert.rejects(editingOrder('/구간자막 20 40 겹침', session), /겹칩니다/)
})
