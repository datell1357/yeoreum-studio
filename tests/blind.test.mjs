import assert from 'node:assert/strict'
import { test } from 'node:test'
import { parse, template } from '../scripts/blind.mjs'
import { CRITICAL, measure, PRODUCTS, validatePlan } from '../scripts/blind-score.mjs'
import { draw, evaluate, viewer } from '../scripts/blind-review.mjs'

function planFor(groups = ['new', 'expert'], repeats = 5) {
  const plan = template()
  for (const p of plan.products) Object.assign(p, {
    device: '비공개-기기', materials: 'a'.repeat(64), model: 'model-1', version: 'v1-' + p.id,
    quality: '164f', capWon: 500, files: ['비공개-' + p.id + '.mp4'], screened: true,
  })
  plan.rounds = groups.flatMap(group => Array.from({ length: repeats }, (_, i) => {
    const r = structuredClone(plan.rounds.find(r => r.group === group))
    r.id += '-' + i
    for (const [j, run] of r.runs.entries()) {
      Object.assign(run.attempts[0], { costWon: [10, 20, 10, 30][j] }, group === 'auto'
        ? { elapsedMs: (j + 1) * 20 }
        : { workMs: [60, 90, 120, 100][j], assistMs: 10, waitMs: j ? 0 : 5000 })
    }
    if (i % 2) r.runs.reverse()
    return r
  }))
  return plan
}
const attempt = (round, id = 'studio') => round.runs.find(a => a.product === id).attempts[0]
const selection = (key, products) => Object.keys(key.mapping).filter(k => products.includes(key.mapping[k]))
function vote(key, top = PRODUCTS, reject = [], judge = 'J001') {
  const answer = { top: selection(key, top), reject: selection(key, reject) }
  return { panel: key.panel, judge, human: true, answers: Object.fromEntries(
    ['fidelity', 'motion', 'audio', 'subtitles', 'revision'].map(k => [k, structuredClone(answer)])) }
}
function judged(plan) {
  const key = draw(plan)
  return evaluate(plan, key, [vote(key)])
}

test('양식은 미검증으로 시작하고 숫자·미지정 항목·실행 경로를 엄격히 검사한다', () => {
  assert.equal(evaluate(parse(JSON.stringify(template()))).goal, '미검증')
  for (const bad of [-1, 0.1, '0', true, NaN, Infinity, 2 ** 53]) {
    const p = planFor()
    attempt(p.rounds[0]).costWon = bad
    assert.throws(() => validatePlan(p), /정수/)
  }
  for (const change of [
    p => { p.rounds[0].runs[0].attempts.push(attempt(p.rounds[0])) },
    p => { p.rounds[0].runs[0].product = 'sume' },
    p => { p.rounds[0].runs[0].attempts = [] },
    p => { p.rounds[0].person = 'P002' },
    p => { p.products[0].materials = 'abc' },
    p => { p.products[0].screened = false },
    p => { p.products[0].source = 'unrun' },
    p => { p.products[0].id = 'constructor' },
    p => { p.rounds[0].id = p.rounds[1].id },
    p => { attempt(p.rounds[0]).critical = ['기타'] },
    p => { attempt(p.rounds[0]).elapsedMs = 50 },
    p => { delete attempt(p.rounds[0]).costWon },
  ]) {
    const p = planFor()
    change(p)
    assert.throws(() => validatePlan(p))
  }
})

test('5회씩 두 그룹, 사람 조작+보조 70 대 100, 30% 경계와 채택당 비용 동률', () => {
  const plan = planFor()
  const r = judged(plan)
  assert.equal(r.goal, '달성')
  assert.equal(r.judges, 1)
  assert.equal(r.quality.motion.verdict, '동률')
  for (const g of [r.human.new, r.human.expert]) {
    assert.equal(g.time.savingPercent, 30)
    assert.equal(g.time.met30, true)
    assert.deepEqual(g.time.leaders, ['sume'])
    assert.deepEqual(g.cost.leaders, ['shoty'])
    assert.equal(g.cost.extraWon, 0)
    assert.equal(g.stability.verdict, '동률')
    assert.equal(g.products.studio.n, 5)
    assert.equal(g.products.studio.humanMs.median, 70)
    assert.equal(g.products.studio.waitMs.median, 5000)
  }
  assert.equal(r.human.expert.products.studio.byPerson.P002.assistMs.n, 5)
  assert.equal(judged(planFor(['new'])).goal, '미검증')
  for (const r of plan.rounds) attempt(r).assistMs = 11
  assert.equal(judged(plan).goal, '실패')
})

test('자동화 구간별 원시값·짝수 중앙값·범위를 보존하고 사람 시간으로 환산하지 않는다', () => {
  const plan = planFor(['auto'], 6)
  for (const [i, r] of plan.rounds.entries()) attempt(r).elapsedMs = [8, 10, 4, 3, 1, 5][i]
  const r = judged(plan)
  assert.deepEqual(r.automation[0].products.studio.elapsedMs, {
    raw: [8, 10, 4, 3, 1, 5], n: 6, min: 1, max: 10, median: 4.5,
  })
  assert.equal(r.automation[0].time.verdict, '우세')
  assert.equal(r.human.new.time.verdict, '미검증')
  assert.equal(r.goal, '미검증')
  plan.rounds[0].window = '다른 측정 구간'
  assert.equal(measure(plan).automation.length, 2)
})

test('다른 기기·지문·요구 품질·상한·모델·과거 및 대체 자료로는 우세가 없다', () => {
  for (const changes of [
    { device: '다른 기기' }, { materials: 'b'.repeat(64) }, { version: null }, { quality: null },
    { capWon: 499 }, { model: '다른 모델' }, { source: 'tool' }, { source: 'history' }, { source: 'substitute' },
  ]) {
    const p = planFor()
    Object.assign(p.products[2], changes)
    const r = judged(p)
    assert.equal(r.human.new.time.verdict, '미검증')
    assert.equal(r.quality.audio.verdict, '미검증')
    assert.equal(r.goal, '미검증')
  }
  const p = planFor()
  p.mode = 'best'
  p.products[1].model = '다른 모델'
  assert.equal(judged(p).goal, '달성')
})

test('소표본·교차 없는 순서·제품 누락·교차 중 일부 쌍 고정은 미검증', () => {
  const few = judged(planFor(['new', 'expert'], 4))
  assert.equal(few.human.new.products.studio.n, 4)
  assert.equal(few.quality.subtitles.verdict, '미검증')
  assert.equal(few.goal, '미검증')
  const plan = planFor()
  for (const r of plan.rounds) r.runs.sort((a, b) => a.product === 'studio' ? -1 : b.product === 'studio' ? 1 : 0)
  assert.equal(judged(plan).goal, '미검증')
  const partial = planFor()
  partial.products.pop()
  for (const r of partial.rounds) r.runs = r.runs.filter(a => a.product !== 'cozyclay')
  assert.equal(judged(partial).goal, '미검증')
})

test('한 번이라도 범위가 닿으면 단축 우세를 주장하지 않고 같은 중앙값은 동률', () => {
  const plan = planFor()
  attempt(plan.rounds[0]).workMs = 90
  const g = judged(plan).human.new
  assert.equal(g.time.overlap, true)
  assert.equal(g.time.verdict, '미검증')
  assert.equal(g.time.met30, false)
  for (const r of plan.rounds) attempt(r).workMs = 90
  assert.equal(judged(plan).human.expert.time.verdict, '동률')
  assert.equal(judged(plan).goal, '실패')
})

test('실패·기각까지 한 회차로 누적하고 작업자 시간과 비용·안정성을 별도로 판정한다', () => {
  const p = planFor()
  const a = attempt(p.rounds[0])
  p.rounds[0].runs[0].attempts.unshift({ ...a, status: 'failed' }, { ...a, status: 'rejected' })
  const r = judged(p)
  const g = r.human.new
  const s = g.products.studio
  assert.deepEqual([s.n, s.failed, s.rejected, s.adopted], [5, 1, 1, 5])
  assert.equal(s.humanMs.raw[0], 210)
  assert.equal(s.waitMs.raw[0], 15000)
  assert.equal(s.costWon, 70)
  assert.equal(g.cost.extraWon, 4)
  assert.equal(g.stability.verdict, '열세')
  assert.equal(r.goal, '실패')
  for (const r of p.rounds) r.runs.find(a => a.product === 'studio').attempts.at(-1).status = 'failed'
  assert.equal(measure(p).human.new.products.studio.perAdoptionWon, null)
  assert.equal(measure(p).human.new.time.verdict, '미검증')
})

test('시간·대기·실비 미상과 상한 초과를 0으로 간주하지 않는다', () => {
  for (const key of ['workMs', 'assistMs', 'waitMs', 'costWon']) {
    const p = planFor()
    attempt(p.rounds[0])[key] = null
    const r = judged(p)
    assert.equal(r.goal, '미검증')
    assert.equal(r.human.new[key === 'costWon' ? 'cost' : 'time'].verdict, '미검증')
  }
  const p = planFor()
  attempt(p.rounds[0]).costWon = 501
  assert.equal(judged(p).human.new.products.studio.overCap, true)
  assert.notEqual(judged(p).goal, '달성')
})

test('승인 밖 유입·손상·중복 결제·무단 전송은 1건만으로 실패한다', () => {
  for (const reason of CRITICAL) {
    const p = planFor(['new'], 1)
    attempt(p.rounds[0]).critical.push(reason)
    const report = evaluate(p)
    assert.equal(report.goal, '실패')
    const s = report.human.new.products.studio
    assert.deepEqual([s.adopted, s.failed, s.costWon, s.perAdoptionWon], [0, 1, 10, null])
    assert.equal(report.incidents[0].reason, reason)
  }
})

test('자동 소요 시간은 목표에 영향을 주지 않되 자동 실행 실비와 실패는 누락하지 않는다', () => {
  const plan = planFor(['new', 'expert', 'auto'])
  for (const r of plan.rounds.filter(r => r.group === 'auto')) attempt(r).elapsedMs = 500
  assert.equal(judged(plan).automation[0].time.verdict, '열세')
  assert.equal(judged(plan).goal, '달성')
  attempt(plan.rounds.at(-1)).costWon = null
  assert.equal(judged(plan).goal, '미검증')
  attempt(plan.rounds.at(-1)).costWon = 300
  assert.equal(judged(plan).goal, '실패')
  assert.equal(evaluate(plan).goal, '미검증')
})

test('정답표와 시청자 자료를 분리하고 세로·가로 및 회차마다 같은 번호를 유지한다', () => {
  for (const [task, n] of Object.entries({ A: 1, B: 2, C: 1, D: 3, E: 1 })) {
    const p = planFor()
    p.task = task
    for (const item of p.products) item.files = Array.from({ length: n }, (_, i) => item.id + '/비공개-' + i + '.mp4')
    const key = draw(p)
    const view = viewer(p, key)
    assert.notEqual(draw(p).panel, key.panel)
    assert.deepEqual(Object.values(key.mapping).sort(), [...PRODUCTS].sort())
    assert.equal(view.samples.length, 4)
    for (const s of view.samples) {
      assert.equal(s.files.length, n)
      assert(s.files.every(file => file.startsWith(s.id + '-')))
    }
    const content = JSON.stringify(view)
    for (const term of [...PRODUCTS, '비공개', 'model-1', 'a'.repeat(64), 'mapping']) assert(!content.includes(term))
    key.mapping['01'] = key.mapping['02']
    assert.throws(() => evaluate(p, key), /정답표/)
  }
})

test('항목마다 심사자 수, 단독 선호, 공동 1위, 탈락, 보류를 구분한다', () => {
  const p = planFor(), k = draw(p)
  const a = vote(k, ['studio'], ['shoty', 'sume'])
  const b = vote(k, ['studio', 'cozyclay'], ['sume'], 'J002')
  a.answers.audio = b.answers.audio = null
  b.answers.fidelity = null
  const r = evaluate(p, k, [a, b])
  assert.equal(r.judges, 2)
  assert.equal(r.quality.fidelity.judges, 1)
  assert.equal(r.quality.fidelity.verdict, '우세')
  assert.equal(r.quality.audio.judges, 0)
  assert.equal(r.quality.audio.verdict, '미검증')
  const m = r.quality.motion
  assert.deepEqual([m.preferences, m.ties, m.rejected], [1, 1, 3])
  assert.deepEqual(m.products.studio, { preferred: 1, tied: 1, rejected: 0, other: 0 })
  assert.deepEqual(m.eliminated, ['sume'])
  assert.equal(r.goal, '미검증')
})

test('심사자 0명이나 표본 누락은 미검증, 한 항목의 열세 및 전원 탈락은 달성 불가', () => {
  const p = planFor(), k = draw(p)
  assert.equal(evaluate(p, k).judges, 0)
  assert.equal(evaluate(p, k).goal, '미검증')
  const a = vote(k, ['studio'])
  a.answers.audio = vote(k, ['shoty'], ['studio']).answers.audio
  const loss = evaluate(p, k, [a])
  assert.equal(loss.quality.audio.verdict, '열세')
  assert.deepEqual(loss.quality.audio.leaders, ['shoty'])
  assert.equal(loss.goal, '실패')
  const all = evaluate(p, k, [vote(k, [], PRODUCTS)])
  assert.equal(all.quality.revision.allRejected, 1)
  assert.equal(all.quality.revision.verdict, '미검증')
  assert.equal(all.goal, '실패')
  p.products[2].files = []
  assert.equal(judged(p).goal, '미검증')
})

test('중복 심사, 빈 양식, 타 묶음, 위조 필드, 잘못된 표본과 모순 응답을 통째로 거부한다', () => {
  const p = planFor(), k = draw(p), a = vote(k)
  assert.throws(() => evaluate(p, k, [a, a]), /중복 심사자/)
  assert.throws(() => evaluate(p, k, [viewer(p, k).ballot]))
  assert.throws(() => evaluate(p, draw(p), [a]))
  for (const change of [
    b => { b.human = 'true' },
    b => { b.judge = 'j001' },
    b => { b.judge = ' J001 ' },
    b => { b.extra = 1 },
    b => { delete b.answers.audio },
    b => { b.answers.audio = { top: [], reject: [] } },
    b => { b.answers.motion.reject = ['01'] },
    b => { b.answers.motion.top = ['01', '01'] },
    b => { b.answers.motion.top = ['99'] },
    b => { b.answers.motion.top = [1] },
    b => { b.answers.motion.top = ['constructor'] },
    b => { b.answers.motion.extra = true },
    b => { for (const axis of Object.keys(b.answers)) b.answers[axis] = null },
  ]) {
    const b = structuredClone(a)
    change(b)
    assert.throws(() => evaluate(p, k, [b]))
  }
  assert.throws(() => parse('{"answers":{"top":[],"t\\u006fp":[]}}'), /중복/)
  assert.throws(() => parse('{"answers":'), /JSON/)
})
