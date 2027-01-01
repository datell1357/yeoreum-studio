import { test } from 'node:test'
import { readFileSync, readdirSync } from 'node:fs'
import assert from 'node:assert/strict'
import { savedRange, readLimit, tailRequest } from '../src/production/ReviewRange.ts'
import { advance, samples, branchDraft, sourceVersion, startScores } from '../src/production/frames.ts'
import { rawOf, startProduction, current, isWeb, stageKey } from '../src/production/production.ts'

test('10분 동안 24fps와 0.1초를 원점에서 맞추고 시각 이동은 끝에서 멈춘다', () => {
  for (const n of [1, 2, 7, 23, 24, 30, 42, 72, 240, 14400]) {
    const seq = samples(n, true)
    const tenth = samples(n, false)
    assert.equal(seq.length, n)
    assert.equal(new Set(tenth).size, tenth.length)
    for (const [i, x] of tenth.entries()) {
      assert.ok(Math.abs(10 * x - 24 * i) <= 5)
      assert.ok(x >= 0 && x < n)
      if (i) assert.equal(advance(x, n, -1, true), tenth[i - 1])
      if (tenth[i + 1]) assert.equal(advance(x, n, 1, true), tenth[i + 1])
    }
    for (const i of seq) {
      assert.equal(advance(i, n, 1), Math.min(i + 1, n - 1))
      assert.equal(advance(i, n, -1), Math.max(i - 1, 0))
      assert.ok(advance(i, n, 1, true) >= i)
      assert.ok(advance(i, n, -1, true) <= i)
    }
  }
  assert.equal(samples(14400, false).length, 6000)
  assert.deepEqual(samples(12, false), [0, 2, 5, 7, 10])
})

test('작은 수정 계보에서 큰 변경은 최초 원문·시트·카메라를 복원한다', () => {
  const original = current(startProduction()).shot
  const w = structuredClone(original)
  const t = (id, parent) => ({ id, parent, hash: id.repeat(64) })
  const v = (number, raw, take) => ({
    number,
    raw,
    scene: original.id,
    results: [take],
    fields: original.fields,
    refs: [{ name: raw }],
    platform: 'dreamina',
    web: true,
    model: 'test',
  })
  const one = v(1, '처음', t('a', null))
  const two = v(2, '고침', t('b', 'a'))
  const last = v(3, '다시 고침', t('c', 'b'))
  const subject = { version: last, take: last.results[0] }
  const all = [last, two, one]
  assert.equal(sourceVersion(subject, 'fresh_root', all), one)
  assert.equal(sourceVersion(subject, 'incremental_edit', all), last)
  assert.throws(() => sourceVersion(subject, 'fresh_root', [last, two]))
  assert.throws(() => sourceVersion(subject, 'fresh_root', [last, { ...two, scene: 'other' }, one]))
  assert.throws(() => sourceVersion(subject, 'fresh_root', [last, { ...two, results: [t('b', 'c')] }]))
  const verdict = {
    ...startScores(subject.take, false),
    notes: [{ frame: 37, text: '손의 축' }],
    comment: '의견',
  }
  w.cuts[0].frames += 12
  branchDraft(w, { version: one, take: subject.take }, 'fresh_root', verdict, original)
  assert.match(rawOf(w), /^처음\n\n마스터 시트.*\n00:01:13 · 손의 축\n의견$/)
  assert.equal(stageKey(w), stageKey(original))
  assert.equal(w.refs[0].name, '처음')
  assert.equal(w.branch.take, 'c')
  assert.ok(isWeb(w))
  w.refs[0].name = '바뀐 시트'
  w.cuts[0].frames += 1
  assert.equal(one.refs[0].name, '처음')
  assert.notEqual(stageKey(w), stageKey(original))
  branchDraft(w, subject, 'incremental_edit', verdict, original)
  assert.match(rawOf(w), /^다시 고침\n\n직전 결과/)
  assert.equal(w.branch.hash, subject.take.hash)
  assert.deepEqual(startScores(subject.take, true).animation, Array(5).fill(false))
})

const ext = 'src-tauri/extension/'
const read = (name) => readFileSync(ext + name, 'utf8')
const json = (name) => JSON.parse(read(name))
test('공용 확장은 5개 HTTPS 출처와 루프백, 최소 권한으로 구성된다', () => {
  const manifest = json('manifest.json')
  assert.equal(manifest.manifest_version, 3)
  assert.equal(manifest.version, JSON.parse(readFileSync('package.json', 'utf8')).version)
  assert.deepEqual(manifest.permissions.sort(), ['downloads', 'scripting', 'storage'])
  const allowed = ['capcut', 'dreamina', 'gemini', 'higgsfield', 'xbrush']
  assert.deepEqual(
    readdirSync(ext + 'sites').sort(),
    allowed.map((v) => v + '.json')
  )
  const services = allowed.map((id) => json('sites/' + id + '.json'))
  assert.deepEqual(
    manifest.host_permissions.sort(),
    ['http://127.0.0.1/*', ...services.map((s) => s.origin + '/*')].sort()
  )
  for (const spec of services) {
    assert.match(spec.origin, /^https:\/\/[a-z0-9.-]+$/)
    assert.ok(spec.fields.length && spec.files.length)
    // A generic text field must only help detect conflicts, never authorize a write.
    const selectors = spec.fields.flatMap((group) => group.split(',').map((s) => s.trim()))
    for (const field of ['textarea', 'input', '[contenteditable=true]', '[role=textbox]']) {
      assert.ok(!selectors.includes(field), spec.name + ' 입력 칸의 용도가 명확해야 합니다.')
    }
    assert.ok(spec.files.every((x) => x.includes('input[type=file]')))
  }
  for (const key of [
    'externally_connectable',
    'web_accessible_resources',
    'content_scripts',
    'optional_permissions',
  ])
    assert.equal(manifest[key], undefined)
  const page = read('page.js')
  assert.doesNotMatch(
    page,
    /(?:\.click|\.submit|\.requestSubmit|fetch|eval|postMessage|KeyboardEvent|MouseEvent|XMLHttpRequest|sendBeacon|WebSocket)\s*\(|\binnerHTML\b|\.localStorage\b/
  )
  assert.match(page, /requires_human_submit\s*!==\s*true/)
  const worker = read('worker.js')
  assert.doesNotMatch(
    worker,
    /chrome\.(cookies|history|webRequest|debugger|windows)|chrome\.tabs\.(create|update|reload|remove|move)|chrome\.storage\.(local|sync)|\bMAIN\b/
  )
  assert.match(worker, /chrome\.storage\.session/)
  assert.match(worker, /byExtensionId\s*!==\s*chrome\.runtime\.id/)
  assert.match(worker, /documentIds/)
  assert.doesNotMatch(read('popup.html'), /https?:\/\/|on(?:load|click)=/)
})

test('단독 검수는 마지막 한 장을 직접 확인하고 원본과 같은 판정만 잠근다', () => {
  const meta = { id: 'first', proof: 'proof', hash: 'source', left: 0, count: 97, right: 97 }
  const last = { frame: 96, hash: 'a'.repeat(64) }
  const range = { id: 'decision', version: 'v1', proof: meta.proof, hash: meta.hash, common: 0,
    choice: 'standalone', right: 97, end: 97, last }
  const take = { id: 'first', kind: 'video', status: 'passed', hash: meta.hash }
  const saved = (overrides = {}, proof = meta) =>
    savedRange({ ...take, scores: { proof: meta.proof, range: { ...range, ...overrides } } }, 'v1', proof)
  for (let i = 0; i < 96; i++) assert.equal(readLimit(meta, i), 96)
  assert.equal(readLimit(meta, 96), 97)
  assert.equal(readLimit({ ...meta, right: 1, count: 1 }, 0), 1)
  assert.equal(tailRequest(meta, null, null), null)
  assert.equal(tailRequest(meta, 'include', 'seen'), null)
  assert.deepEqual(tailRequest(meta, null, 'seen'), { choice: 'standalone', frame: 96, receipt: 'seen' })
  assert.deepEqual(saved(), range)
  for (const change of [{ choice: 'common' }, { choice: 'include' }, { version: 'v2' }, { last: null },
    { common: 97 }, { end: 98 }, { hash: 'changed' }, { last: { ...last, frame: 95 } }])
    assert.equal(saved(change), null)
  assert.equal(saved({}, { ...meta, needsReview: true }), null)
  assert.equal(saved({}, { ...meta, left: 97 }), null)
})

test('동기 검수는 공통 끝과 미대조 끝을 구분하고 단독 검수로 바뀌지 않는다', () => {
  const paired = { left: 60, count: 60, right: 72 }
  assert.equal(readLimit(paired, 59), 60)
  assert.equal(readLimit(paired, 60), 71)
  assert.equal(readLimit(paired, 71), 72)
  assert.equal(tailRequest(paired, null, 'seen'), null)
  assert.deepEqual(tailRequest(paired, 'exclude', null), { choice: 'exclude' })
  assert.deepEqual(tailRequest(paired, 'include', 'seen'), { choice: 'include', frame: 71, receipt: 'seen' })
  assert.equal(tailRequest({ ...paired, right: 60 }, null, 'seen'), null)
})
