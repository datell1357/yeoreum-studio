import { test } from 'node:test'
import assert from 'node:assert/strict'
import { registerHooks } from 'node:module'
import { act, createElement } from 'react'
import { createRoot } from 'react-dom/client'
import { checkBoard, makeBoard } from '../src/production/board.ts'
import { addScene, current, listScenes, rawKey, startProduction } from '../src/production/production.ts'
import { editProblem, emptyAssembly, makeClip } from '../src/production/timeline.ts'
import { previewOrders } from '../src/production/direction-orders.ts'

// Node 24에서 제작 세션의 확장자 없는 번들러용 import만 연결한다.
const hooks = registerHooks({
  resolve(name, ctx, resolve) {
    if (ctx.parentURL?.endsWith('/src/production/session.ts') && name.startsWith('./') && !name.endsWith('.ts'))
      return resolve(name + '.ts', ctx)
    return resolve(name, ctx)
  },
})
const { useProductionState, automatic } = await import('../src/production/session.ts')
hooks.deregister()

const order = '첫 씬과 세 번째 씬은 50mm로 하고 길이는 3초로 맞춰 줘. 타임라인 1번과 3번 컷은 음소거해 줘.'
function data() {
  const value = startProduction()
  addScene(value, false, false)
  addScene(value, true, false)
  for (const { shot } of listScenes(value)) shot.fields = automatic(shot, '드라마')
  const { shot } = current(value)
  shot.mode = 'raw'
  shot.originals[rawKey(shot)] = '수동 원문'
  const source = {
    id: crypto.randomUUID(), scene: shot.id, first: 12, frames: 72, model: '검수본',
    proof: 'a'.repeat(64), version: 1,
  }
  const camera = { ...source, id: crypto.randomUUID(), camera: true, proof: 'b'.repeat(64) }
  const take = {
    id: source.id, kind: 'video', status: 'passed', locked: true, scores: { proof: source.proof },
  }
  const versions = [{ id: crypto.randomUUID(), scene: shot.id, number: 1, results: [take], raw: '승인판' }]
  value.timeline = { ...emptyAssembly('16:9'), clips: [makeClip(camera), makeClip(source), makeClip(source)] }
  const stored = { doc: { value, rev: 4 }, versions, output: [], backupFailed: false, delivery: { final: { hash: 'c'.repeat(64) } } }
  return { stored, catalog: { list: [source, camera], missing: [], invalid: 0 } }
}

// 실제 React 훅을 마운트한다. 화면 요소와 Tauri는 실행하지 않고 IPC 경계에서만 응답을 대체한다.
async function sessionFixture(t) {
  const { stored, catalog } = data()
  const calls = []
  const project = { id: crypto.randomUUID(), genre: '드라마' }
  const initial = {
    project, revision: 1, notice() {}, fail(e) { throw e }, showPanel() {},
    async send({ type, project: id, task }) {
      assert.equal(type, 'production')
      assert.equal(id, project.id)
      calls.push(task.op + (task.request ? '/' + task.request.kind : ''))
      if (task.op === 'load') return structuredClone(stored)
      if (task.op === 'save') {
        assert.equal(task.rev, stored.doc.rev)
        assert.deepEqual(makeBoard(task.body), task.board)
        assert.equal(checkBoard(task.board).valid, true)
        assert.equal(editProblem(task.body.timeline), '')
        stored.doc = { value: JSON.parse(JSON.stringify(task.body)), rev: task.rev + 1 }
        stored.delivery = {}
        return stored.doc.rev
      }
      if (task.op === 'timeline' && task.request.kind === 'catalog') return structuredClone(catalog)
      if (task.op === 'timeline' && task.request.kind === 'latest') return structuredClone(stored.delivery)
      if (task.op === 'schedule' && task.request.kind === 'status') return false
      assert.fail('허용하지 않은 요청')
    },
  }
  const ownerDocument = { addEventListener() {} }
  const host = { nodeType: 1, tagName: 'DIV', nodeName: 'DIV', addEventListener() {}, ownerDocument }
  globalThis.IS_REACT_ACT_ENVIRONMENT = true
  globalThis.window = { HTMLIFrameElement: class {}, document: ownerDocument }
  const root = createRoot(host)
  t.after(async () => {
    await act(async () => root.unmount())
    delete globalThis.window
    delete globalThis.IS_REACT_ACT_ENVIRONMENT
  })
  let session
  function Harness() {
    session = useProductionState(initial)
    return null
  }
  await act(async () => root.render(createElement(Harness)))
  await act(async () => session.move(3))
  assert.ok(session.ready)
  const live = () => ({ session, project: project.id, profile: 'local', genre: project.genre, revision: 1 })
  return { live, stored, catalog, calls, get s() { return session } }
}

test('취소와 거부는 편집 이력·저장·실행을 만들지 않는다', async (t) => {
  const f = await sessionFixture(t)
  const original = f.s.body
  for (const invalid of ['1번 씬 35mm, 9번 컷 음소거', '1번 컷 음소거하고 생성해 줘', '1번 씬 렌즈 32mm']) {
    await assert.rejects(previewOrders(invalid, f.live))
  }
  assert.deepEqual(f.calls, ['load'])
  let open = true
  const proposed = await previewOrders(order, () => open ? f.live() : null)
  assert.equal(proposed.report.changes.length, 6)
  open = false
  await assert.rejects(proposed.apply(), /다시 비교/)
  assert.equal(f.s.body, original)
  assert.equal(f.s.undo, false)
  assert.equal(f.s.dirty, false)
  assert.deepEqual(f.calls, ['load', 'timeline/catalog'])
})

test('실제 세션에서 6개 값을 한 번에 적용·취소·재실행하고 이전 미저장 작업까지 복귀한다', async (t) => {
  const f = await sessionFixture(t)
  await act(async () => f.s.edit((s) => { s.notes = '아직 저장하지 않은 메모' }))
  const before = f.s.body
  const locked = structuredClone(f.s.allVersions)
  const plan = await previewOrders(order, f.live)
  assert.equal(f.s.body, before)
  let undo
  await act(async () => { undo = await plan.apply() })
  const applied = f.s.body
  assert.deepEqual(listScenes(applied).map(({ shot }) => shot.cuts[0].camera.lens), [50, 32, 50])
  assert.deepEqual(listScenes(applied).map(({ shot }) => shot.cuts[0].frames), [72, 48, 72])
  assert.deepEqual(applied.timeline.clips.map((v) => v.volume), [0, 100, 0])
  assert.equal(editProblem(applied.timeline), '')
  assert.deepEqual(listScenes(applied)[1].shot, listScenes(before)[1].shot)
  for (const i of [0, 2]) {
    const { shot } = listScenes(applied)[i]
    assert.deepEqual(shot.fields, automatic(shot, '드라마'))
  }
  assert.deepEqual(current(applied).shot.originals, current(before).shot.originals)
  assert.deepEqual(f.s.allVersions, locked)
  assert.equal(f.s.dirty, true)
  assert.deepEqual(f.s.delivery, {})
  await assert.rejects(plan.apply(), /다시 비교/)
  await act(async () => undo())
  assert.equal(f.s.body, before)
  assert.equal(f.s.shot.notes, '아직 저장하지 않은 메모')
  assert.ok(f.s.delivery.final)
  assert.equal(f.s.redo, true)
  await act(async () => f.s.historyMove(true))
  assert.equal(f.s.body, applied)
  await act(async () => f.s.historyMove())
  await act(async () => f.s.historyMove())
  assert.equal(f.s.dirty, false)
  assert.equal(f.s.undo, false)
  assert.deepEqual(f.calls, ['load', 'timeline/catalog', 'timeline/catalog'])
  assert.equal(f.stored.doc.rev, 4)
})

test('별도 저장과 다시 읽기에서 제작 세션과 모의 저장소의 문서·5열 배치·검수 기록 일치', async (t) => {
  const f = await sessionFixture(t)
  await act(async () => f.s.move(6))
  const original = structuredClone(f.stored)
  const plan = await previewOrders(order, f.live)
  await act(async () => { await plan.apply() })
  assert.deepEqual(f.stored, original)
  const edit = structuredClone(f.s.body)
  await act(async () => f.s.save())
  assert.equal(f.s.rev, 5)
  assert.equal(f.s.dirty, false)
  await act(async () => f.s.reload())
  assert.equal(f.s.ready, true)
  assert.deepEqual(f.s.body, edit)
  assert.equal(editProblem(f.s.body.timeline), '')
  assert.equal(f.s.undo, false)
  assert.deepEqual(f.s.allVersions, original.versions)
  assert.deepEqual(f.s.board, makeBoard(original.doc.value))
  assert.deepEqual(f.calls, [
    'load', 'timeline/catalog', 'timeline/catalog', 'save', 'timeline/latest', 'schedule/status', 'load',
  ])
})

test('비교 후 바뀐 작품·프로필·씬·편집·승인 상태와 작업 중 재진입을 거절한다', async (t) => {
  const f = await sessionFixture(t)
  let ctx = f.live()
  const live = () => ctx
  const proposal = await previewOrders(order, live)
  const before = ctx.session.body
  for (const change of [{ profile: 'other' }, { project: 'other' }, { revision: 2 }, { genre: '다큐' }]) {
    ctx = { ...f.live(), ...change }
    await assert.rejects(proposal.apply(), /다시 비교/)
  }
  for (const change of [{ rev: 5 }, { phase: 4 }, { busy: '저장 중' }, { ready: false }, { delivery: {} },
    { allVersions: [] }, { query: async () => assert.fail() }]) {
    ctx = { ...f.live(), session: { ...f.s, ...change } }
    await assert.rejects(proposal.apply(), /다시 비교/)
  }
  ctx = f.live()
  before.timeline.clips[0].end -= 1
  await assert.rejects(proposal.apply(), /다시 비교/)
  before.timeline.clips[0].end += 1
  current(before).shot.title += ' 변경'
  await assert.rejects(proposal.apply(), /다시 비교/)
  await act(async () => f.s.choose(listScenes(before)[0].shot.id))
  await assert.rejects(proposal.apply(), /다시 비교/)
  assert.equal(f.s.body.timeline.clips[0].volume, 100)
  assert.deepEqual(f.calls, ['load', 'timeline/catalog'])
})

test('연결 원본·승인 구간·검수 근거·잠금 불일치는 확인 후에도 전량 거부한다', async (t) => {
  const f = await sessionFixture(t)
  const p = await previewOrders(order, f.live)
  const [generated, camera] = f.catalog.list
  for (const change of [{ first: -1 }, { first: 13 }, { frames: 71 }, { proof: 'changed' }, { id: 'missing' }]) {
    f.catalog.list[0] = { ...generated, ...change }
    await assert.rejects(p.apply())
  }
  f.catalog.list = [generated, generated, camera]
  await assert.rejects(p.apply(), /중복/)
  f.catalog.list = [generated, { ...camera, proof: 'changed' }]
  await assert.rejects(p.apply(), /다시 비교/)
  f.catalog.list = [generated, camera]
  f.s.allVersions[0].results[0].locked = false
  await assert.rejects(p.apply(), /다시 비교/)
  await assert.rejects(previewOrders(order, f.live), /잠금/)
  assert.deepEqual(f.s.body, f.stored.doc.value)
  assert.equal(f.s.undo, false)
})

test('원본 재조회가 끝나는 사이 취소하거나 타임라인이 바뀌어도 적용하지 않는다', async (t) => {
  const f = await sessionFixture(t)
  for (const cancel of [true, false]) {
    const wait = Promise.withResolvers()
    let first = true, open = true
    const query = async () => first ? (first = false, f.catalog) : wait.promise
    const live = () => open ? { ...f.live(), session: { ...f.s, query } } : null
    const proposal = await previewOrders(order, live)
    const applying = proposal.apply()
    if (cancel) open = false
    else await act(async () => f.s.edit((_, v) => { v.timeline.clips[2].volume = 85 }))
    wait.resolve(f.catalog)
    await assert.rejects(applying, /다시 비교/)
    assert.deepEqual(f.s.body.timeline.clips.map((v) => v.volume), [100, 100, cancel ? 100 : 85])
    assert.equal(f.s.shot.cuts[0].camera.lens, 32)
  }
})

test('초안 뒤의 다른 편집을 지시 되돌리기가 취소하지 않는다', async (t) => {
  const f = await sessionFixture(t)
  const proposed = await previewOrders('현재 씬 렌즈 85mm', f.live)
  let undo
  await act(async () => { undo = await proposed.apply() })
  await act(async () => f.s.edit((s) => { s.notes = '다음 메모' }))
  assert.throws(() => undo(), /뒤이은/)
  assert.equal(f.s.shot.notes, '다음 메모')
  assert.deepEqual(f.calls, ['load'])
})
